import type { CallToolResult } from "@modelcontextprotocol/server";
import { CHARACTER_LIMIT } from "./config.js";

export type ToolText = CallToolResult;

export function text(s: string, isError = false): ToolText {
  return { content: [{ type: "text", text: s }], ...(isError ? { isError: true } : {}) };
}

/**
 * Serialize a response under the character limit. When the payload holds an array
 * (contacts, events, opportunities...), drop trailing items instead of cutting mid-JSON
 * and say how many were left out.
 */
export function jsonUnderLimit(data: unknown, limit = CHARACTER_LIMIT): { text: string; truncated: boolean; note?: string } {
  let out = JSON.stringify(data, null, 2);
  if (out.length <= limit) return { text: out, truncated: false };

  if (data && typeof data === "object" && !Array.isArray(data)) {
    const obj = { ...(data as Record<string, unknown>) };
    const arrKey = Object.keys(obj).find(k => Array.isArray(obj[k]) && (obj[k] as unknown[]).length > 1);
    if (arrKey) {
      const full = obj[arrKey] as unknown[];
      let items = full;
      while (items.length > 1 && out.length > limit) {
        items = items.slice(0, Math.ceil(items.length / 2));
        out = JSON.stringify({ ...obj, [arrKey]: items }, null, 2);
      }
      const note = `Showing ${items.length} of ${full.length} "${arrKey}" items (response capped at ${limit} chars). Narrow the request or page with the API's own cursor/limit params.`;
      return { text: out, truncated: true, note };
    }
  }
  if (Array.isArray(data) && data.length > 1) {
    let items = data;
    while (items.length > 1 && out.length > limit) {
      items = items.slice(0, Math.ceil(items.length / 2));
      out = JSON.stringify(items, null, 2);
    }
    return { text: out, truncated: true, note: `Showing ${items.length} of ${data.length} items (response capped at ${limit} chars).` };
  }
  return { text: out.slice(0, limit) + "\n…", truncated: true, note: `Response cut at ${limit} chars.` };
}

export function jsonResult(data: unknown, prefix?: string): ToolText {
  const { text: body, note } = jsonUnderLimit(data);
  const parts = [prefix, body, note ? `\n${note}` : undefined].filter(Boolean);
  return { content: [{ type: "text", text: parts.join("\n") }] };
}
