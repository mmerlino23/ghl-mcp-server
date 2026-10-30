#!/usr/bin/env node
/**
 * Builds catalog/<set>.json from the official HighLevel OpenAPI specs.
 *
 * Usage:
 *   node scripts/build-catalog.mjs <path-to-highlevel-api-docs-repo>
 *
 * Source repo: https://github.com/GoHighLevel/highlevel-api-docs
 *   apps/*.json      -> "stable" set (Version header 2021-07-28 / 2021-04-15)
 *   apps/v3/*.json   -> "v3" set     (Version header v3)
 *
 * The catalog is what the MCP server loads at runtime. Re-run this whenever
 * HighLevel updates their specs; nothing else needs to change.
 */
import { readFileSync, readdirSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join, dirname, resolve, basename } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const repo = process.argv[2];
if (!repo || !existsSync(join(repo, "apps"))) {
  console.error("Usage: node scripts/build-catalog.mjs <path-to-highlevel-api-docs-repo>");
  process.exit(1);
}

const OUT_DIR = resolve(__dirname, "..", "catalog");
mkdirSync(OUT_DIR, { recursive: true });

const METHODS = new Set(["get", "post", "put", "patch", "delete"]);
const MAX_DEPTH = 6;
const MAX_DESC = 400;

// ---------- $ref resolution ----------

const fileCache = new Map();
function loadJson(path) {
  const key = resolve(path);
  if (!fileCache.has(key)) fileCache.set(key, JSON.parse(readFileSync(key, "utf8")));
  return fileCache.get(key);
}

function resolveRef(ref, fromFile) {
  const [filePart, pointer] = ref.split("#");
  const doc = filePart ? loadJson(resolve(dirname(fromFile), filePart)) : loadJson(fromFile);
  const file = filePart ? resolve(dirname(fromFile), filePart) : fromFile;
  let node = doc;
  for (const seg of (pointer || "").split("/").filter(Boolean)) {
    node = node?.[seg.replace(/~1/g, "/").replace(/~0/g, "~")];
    if (node === undefined) return { node: undefined, file };
  }
  return { node, file };
}

function trimDesc(s) {
  if (typeof s !== "string") return undefined;
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > MAX_DESC ? t.slice(0, MAX_DESC - 1) + "…" : t;
}

/** Dereference and compact a JSON schema. Keeps only what a model needs to build a request. */
function compact(schema, file, depth = 0, seen = new Set()) {
  if (!schema || typeof schema !== "object") return schema;
  if (schema.$ref) {
    const key = `${file}#${schema.$ref}`;
    if (seen.has(key) || depth > MAX_DEPTH) return { type: "object", description: `(${schema.$ref.split("/").pop()})` };
    const { node, file: f } = resolveRef(schema.$ref, file);
    if (!node) return { type: "object", description: `(unresolved ${schema.$ref})` };
    return compact(node, f, depth + 1, new Set([...seen, key]));
  }
  const out = {};
  for (const k of ["type", "format", "enum", "example", "default", "minimum", "maximum", "minLength", "maxLength", "nullable", "deprecated"]) {
    if (schema[k] !== undefined) out[k] = schema[k];
  }
  if (schema.description) out.description = trimDesc(schema.description);
  if (schema.properties) {
    out.type = out.type ?? "object";
    out.properties = {};
    for (const [name, prop] of Object.entries(schema.properties)) {
      out.properties[name] = depth >= MAX_DEPTH ? { type: prop?.type ?? "object" } : compact(prop, file, depth + 1, seen);
    }
  }
  if (Array.isArray(schema.required) && schema.required.length) out.required = schema.required;
  if (schema.items) out.items = compact(schema.items, file, depth + 1, seen);
  if (schema.additionalProperties && typeof schema.additionalProperties === "object") {
    out.additionalProperties = compact(schema.additionalProperties, file, depth + 1, seen);
  }
  for (const comb of ["oneOf", "anyOf", "allOf"]) {
    if (Array.isArray(schema[comb])) out[comb] = schema[comb].map(s => compact(s, file, depth + 1, seen));
  }
  if (!out.type && !out.properties && !out.oneOf && !out.anyOf && !out.allOf && !out.items) out.type = "object";
  return out;
}

// ---------- Build one catalog set ----------

function buildSet(specDir, setName) {
  const files = readdirSync(specDir).filter(f => f.endsWith(".json")).sort();
  const operations = [];
  const modules = {};

  for (const f of files) {
    const file = join(specDir, f);
    const doc = loadJson(file);
    const module = basename(f, ".json").replace(/-v3$/, "");
    const title = doc.info?.title ?? module;
    modules[module] = { title, description: trimDesc(doc.info?.description) ?? "", count: 0 };

    for (const [path, item] of Object.entries(doc.paths ?? {})) {
      const shared = Array.isArray(item.parameters) ? item.parameters : [];
      for (const [method, op] of Object.entries(item)) {
        if (!METHODS.has(method)) continue;
        const rawParams = [...shared, ...(op.parameters ?? [])].map(p => (p.$ref ? resolveRef(p.$ref, file).node : p)).filter(Boolean);

        let version;
        const params = [];
        for (const p of rawParams) {
          if (p.in === "header" && p.name.toLowerCase() === "version") {
            version = p.schema?.enum?.[0] ?? p.schema?.example ?? p.schema?.default;
            continue;
          }
          if (p.in === "header" && p.name.toLowerCase() === "authorization") continue;
          params.push({
            name: p.name,
            in: p.in,
            required: Boolean(p.required),
            description: trimDesc(p.description),
            schema: compact(p.schema ?? { type: "string" }, file)
          });
        }

        let body;
        const content = op.requestBody?.content ?? {};
        const ct = Object.keys(content)[0];
        if (ct) {
          body = {
            contentType: ct,
            required: Boolean(op.requestBody?.required),
            description: trimDesc(op.requestBody?.description),
            schema: compact(content[ct].schema ?? { type: "object" }, file)
          };
        }

        const scopes = [];
        for (const sec of op.security ?? []) for (const list of Object.values(sec)) for (const s of list) if (!scopes.includes(s)) scopes.push(s);

        const ok = op.responses?.["200"] ?? op.responses?.["201"];
        const okSchema = ok?.content?.["application/json"]?.schema;

        const opId = op.operationId ?? `${method}-${path.replace(/[^a-z0-9]+/gi, "-")}`;
        operations.push({
          id: `${module}.${opId}`,
          module,
          operationId: opId,
          method: method.toUpperCase(),
          path,
          summary: trimDesc(op.summary) ?? opId,
          description: trimDesc(op.description),
          tags: op.tags ?? [],
          version: version ?? (setName === "v3" ? "v3" : "2021-07-28"),
          deprecated: Boolean(op.deprecated),
          scopes,
          params,
          body,
          response: okSchema ? compact(okSchema, file, 2) : undefined
        });
        modules[module].count++;
      }
    }
  }

  const catalog = {
    set: setName,
    generatedAt: new Date().toISOString(),
    baseUrl: "https://services.leadconnectorhq.com",
    source: "https://github.com/GoHighLevel/highlevel-api-docs",
    modules,
    operations
  };
  const outPath = join(OUT_DIR, `${setName}.json`);
  writeFileSync(outPath, JSON.stringify(catalog));
  console.error(`${setName}: ${operations.length} operations across ${Object.keys(modules).length} modules -> ${outPath}`);
  return catalog;
}

buildSet(join(repo, "apps"), "stable");
if (existsSync(join(repo, "apps", "v3"))) buildSet(join(repo, "apps", "v3"), "v3");
