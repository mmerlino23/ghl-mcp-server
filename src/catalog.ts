import { readFileSync } from "node:fs";
import { CATALOG_SET } from "./config.js";

export type JsonSchema = Record<string, unknown>;

export interface Param {
  name: string;
  in: "path" | "query" | "header" | "cookie";
  required: boolean;
  description?: string;
  schema: JsonSchema;
}

export interface Operation {
  id: string;
  module: string;
  operationId: string;
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  summary: string;
  description?: string;
  tags: string[];
  version: string;
  deprecated: boolean;
  scopes: string[];
  params: Param[];
  body?: { contentType: string; required: boolean; description?: string; schema: JsonSchema };
  response?: JsonSchema;
}

export interface Catalog {
  set: string;
  generatedAt: string;
  baseUrl: string;
  source: string;
  modules: Record<string, { title: string; description: string; count: number }>;
  operations: Operation[];
}

function load(set: string): Catalog {
  const url = new URL(`../catalog/${set}.json`, import.meta.url);
  return JSON.parse(readFileSync(url, "utf8")) as Catalog;
}

export const catalog: Catalog = load(CATALOG_SET);

const byId = new Map<string, Operation>();
const byOpId = new Map<string, Operation[]>();
for (const op of catalog.operations) {
  byId.set(op.id, op);
  const list = byOpId.get(op.operationId) ?? [];
  list.push(op);
  byOpId.set(op.operationId, list);
}

/** Look up by full id ("contacts.get-contact") or bare operationId when it is unique. */
export function getOperation(id: string): Operation | undefined {
  const exact = byId.get(id);
  if (exact) return exact;
  const lower = id.toLowerCase();
  for (const [k, v] of byId) if (k.toLowerCase() === lower) return v;
  const bare = byOpId.get(id) ?? [...byOpId.entries()].find(([k]) => k.toLowerCase() === lower)?.[1];
  if (bare && bare.length === 1) return bare[0];
  return undefined;
}

export function ambiguousMatches(id: string): Operation[] {
  return byOpId.get(id) ?? [];
}

/** Precomputed search text per operation. */
const searchText = new Map<string, string>();
for (const op of catalog.operations) {
  const paramNames = op.params.map(p => p.name).join(" ");
  const bodyProps = Object.keys((op.body?.schema?.properties as Record<string, unknown> | undefined) ?? {}).join(" ");
  searchText.set(
    op.id,
    [op.id, op.module, op.operationId.replace(/-/g, " "), op.method, op.path, op.summary, op.description ?? "", op.tags.join(" "), paramNames, bodyProps]
      .join(" ")
      .toLowerCase()
  );
}

export interface SearchOptions {
  query: string;
  module?: string;
  method?: string;
  limit: number;
}

/** Simple term-scoring search. Good enough to find an endpoint from a few words. */
export function searchOperations({ query, module, method, limit }: SearchOptions): Operation[] {
  const terms = query
    .toLowerCase()
    .split(/[^a-z0-9_]+/)
    .filter(t => t.length > 1);
  const scored: Array<{ op: Operation; score: number }> = [];
  for (const op of catalog.operations) {
    if (module && op.module !== module.toLowerCase()) continue;
    if (method && op.method !== method.toUpperCase()) continue;
    const text = searchText.get(op.id)!;
    let score = 0;
    for (const t of terms) {
      if (op.operationId.toLowerCase().includes(t)) score += 4;
      if (op.summary.toLowerCase().includes(t)) score += 3;
      if (op.path.toLowerCase().includes(t)) score += 2;
      if (op.module.includes(t)) score += 2;
      if (text.includes(t)) score += 1;
    }
    if (terms.length === 0) score = 1;
    if (score > 0) scored.push({ op, score: score - (op.deprecated ? 2 : 0) });
  }
  scored.sort((a, b) => b.score - a.score || a.op.id.localeCompare(b.op.id));
  return scored.slice(0, limit).map(s => s.op);
}

export function isDestructive(op: Operation): boolean {
  if (op.method === "DELETE") return true;
  const id = op.operationId.toLowerCase();
  return /(^|-)(delete|remove|cancel|revoke|bulk-update|removeall)/.test(id) || /remove/.test(op.path.toLowerCase());
}
