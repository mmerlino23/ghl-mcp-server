import { API_BASE_URL, API_KEY, DEFAULT_COMPANY_ID, DEFAULT_LOCATION_ID, READ_ONLY, REQUEST_TIMEOUT_MS } from "./config.js";
import type { Operation } from "./catalog.js";

export type Primitive = string | number | boolean;
export type ParamValues = Record<string, Primitive | Primitive[] | undefined>;

export interface ExecuteInput {
  op: Operation;
  pathParams?: ParamValues;
  queryParams?: ParamValues;
  body?: unknown;
  headers?: Record<string, string>;
  signal: AbortSignal;
}

export interface ExecuteResult {
  status: number;
  ok: boolean;
  url: string;
  data: unknown;
}

export class ApiError extends Error {
  constructor(readonly status: number, readonly url: string, readonly body: unknown) {
    super(httpErrorMessage(status, body));
  }
}

function httpErrorMessage(status: number, body: unknown): string {
  const detail = extractMessage(body);
  switch (status) {
    case 400:
    case 422:
      return `HighLevel rejected the request (HTTP ${status}). ${detail || "Check required fields against ghl_describe_operation."}`;
    case 401:
      return `HighLevel rejected the token (HTTP 401). ${detail || "Check GHL_API_KEY. A Private Integration token looks like pit-…"}`;
    case 403:
      return `Permission denied (HTTP 403). ${detail || "The token is missing a scope this operation needs; see scopes in ghl_describe_operation and enable them on the Private Integration."}`;
    case 404:
      return `Not found (HTTP 404). ${detail || "Check the ID and that it belongs to this location."}`;
    case 429:
      return `Rate limit exceeded (HTTP 429). Wait and retry. ${detail}`.trim();
    default:
      return `HighLevel returned HTTP ${status}. ${detail}`.trim();
  }
}

function extractMessage(body: unknown): string {
  if (!body || typeof body !== "object") return typeof body === "string" ? body.slice(0, 500) : "";
  const b = body as Record<string, unknown>;
  const m = b.message ?? b.error ?? b.msg;
  if (Array.isArray(m)) return m.map(String).join("; ").slice(0, 500);
  if (typeof m === "string") return m.slice(0, 500);
  return JSON.stringify(body).slice(0, 500);
}

const LOCATION_PARAM_NAMES = new Set(["locationId", "location_id"]);
const COMPANY_PARAM_NAMES = new Set(["companyId", "company_id"]);

/** True when an operation only reads: GET, or a POST whose path is a search endpoint. */
export function isReadOperation(op: Operation): boolean {
  if (op.method === "GET") return true;
  return op.method === "POST" && /\/search(\/|$)/.test(op.path);
}

/** Builds URL, injects defaults for locationId/companyId, sets Version header, performs the request. */
export async function executeOperation({ op, pathParams = {}, queryParams = {}, body, headers = {}, signal }: ExecuteInput): Promise<ExecuteResult> {
  if (!API_KEY) throw new Error("GHL_API_KEY is not set. Add a Private Integration token to the server environment.");
  if (READ_ONLY && !isReadOperation(op)) {
    throw new Error(`Read only mode (GHL_READ_ONLY=true): ${op.id} (${op.method} ${op.path}) changes data or sends something, so it was blocked. Nothing was sent.`);
  }

  // Path params
  let path = op.path;
  const missing: string[] = [];
  for (const p of op.params.filter(p => p.in === "path")) {
    let v = pathParams[p.name];
    if (v === undefined && LOCATION_PARAM_NAMES.has(p.name) && DEFAULT_LOCATION_ID) v = DEFAULT_LOCATION_ID;
    if (v === undefined && COMPANY_PARAM_NAMES.has(p.name) && DEFAULT_COMPANY_ID) v = DEFAULT_COMPANY_ID;
    if (v === undefined) {
      missing.push(p.name);
      continue;
    }
    path = path.replace(`{${p.name}}`, encodeURIComponent(String(v)));
  }
  if (missing.length) throw new Error(`Missing path parameter(s): ${missing.join(", ")}. Pass them in path_params.`);

  // Query params
  const url = new URL(path.replace(/^\//, ""), API_BASE_URL + "/");
  const known = new Set(op.params.filter(p => p.in === "query").map(p => p.name));
  const q: ParamValues = { ...queryParams };
  for (const p of op.params.filter(p => p.in === "query" && p.required)) {
    if (q[p.name] === undefined && LOCATION_PARAM_NAMES.has(p.name) && DEFAULT_LOCATION_ID) q[p.name] = DEFAULT_LOCATION_ID;
    if (q[p.name] === undefined && COMPANY_PARAM_NAMES.has(p.name) && DEFAULT_COMPANY_ID) q[p.name] = DEFAULT_COMPANY_ID;
  }
  const missingQ = op.params.filter(p => p.in === "query" && p.required && q[p.name] === undefined).map(p => p.name);
  if (missingQ.length) throw new Error(`Missing required query parameter(s): ${missingQ.join(", ")}. Pass them in query_params.`);
  for (const [k, v] of Object.entries(q)) {
    if (v === undefined) continue;
    if (!known.has(k)) console.error(`[ghl] note: query param "${k}" is not in the spec for ${op.id}; sending anyway`);
    if (Array.isArray(v)) for (const item of v) url.searchParams.append(k, String(item));
    else url.searchParams.set(k, String(v));
  }

  // Body: inject locationId when the schema asks for it and the caller left it out
  let payload = body;
  if (payload && typeof payload === "object" && !Array.isArray(payload) && op.body?.schema) {
    const props = (op.body.schema.properties as Record<string, unknown> | undefined) ?? {};
    const obj = { ...(payload as Record<string, unknown>) };
    for (const name of LOCATION_PARAM_NAMES) if (name in props && obj[name] === undefined && DEFAULT_LOCATION_ID) obj[name] = DEFAULT_LOCATION_ID;
    for (const name of COMPANY_PARAM_NAMES) if (name in props && obj[name] === undefined && DEFAULT_COMPANY_ID) obj[name] = DEFAULT_COMPANY_ID;
    payload = obj;
  }
  if (op.body?.required && payload === undefined) throw new Error(`This operation requires a JSON body. See ghl_describe_operation("${op.id}") for the schema.`);

  const reqHeaders: Record<string, string> = {
    Authorization: `Bearer ${API_KEY}`,
    Accept: "application/json",
    Version: op.version,
    ...headers
  };
  for (const p of op.params.filter(p => p.in === "header")) {
    const v = pathParams[p.name] ?? queryParams[p.name];
    if (v !== undefined) reqHeaders[p.name] = String(v);
  }

  const init: RequestInit = {
    method: op.method,
    headers: reqHeaders,
    signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)])
  };
  if (payload !== undefined && op.method !== "GET") {
    const ct = op.body?.contentType ?? "application/json";
    if (ct === "application/x-www-form-urlencoded") {
      init.body = new URLSearchParams(payload as Record<string, string>).toString();
      reqHeaders["Content-Type"] = ct;
    } else {
      init.body = JSON.stringify(payload);
      reqHeaders["Content-Type"] = "application/json";
    }
  }

  let response: Response;
  try {
    response = await fetch(url, init);
  } catch (error) {
    if (error instanceof DOMException && error.name === "TimeoutError") {
      throw new Error(`HighLevel did not respond within ${REQUEST_TIMEOUT_MS / 1000}s for ${op.method} ${url.pathname}. Retry or narrow the request.`);
    }
    throw error;
  }

  const text = await response.text();
  let data: unknown = text;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    /* non-JSON body stays as text */
  }
  if (!response.ok) throw new ApiError(response.status, url.toString(), data);
  return { status: response.status, ok: true, url: url.toString(), data };
}
