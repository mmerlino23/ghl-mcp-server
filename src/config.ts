export const API_BASE_URL = "https://services.leadconnectorhq.com";
export const CHARACTER_LIMIT = 25_000;
export const REQUEST_TIMEOUT_MS = 30_000;

export const API_KEY = process.env.GHL_API_KEY ?? "";
export const DEFAULT_LOCATION_ID = process.env.GHL_LOCATION_ID ?? "";
export const DEFAULT_COMPANY_ID = process.env.GHL_COMPANY_ID ?? "";
export const CATALOG_SET: "stable" | "v3" = process.env.GHL_API_VERSION === "v3" ? "v3" : "stable";
export const CONFIRM_DESTRUCTIVE = (process.env.GHL_CONFIRM_DESTRUCTIVE ?? "true").toLowerCase() !== "false";

/** GHL_READ_ONLY=true: only GET calls, plus POST calls whose path is a search. Blocks every create, update, send and delete. */
export const READ_ONLY = (process.env.GHL_READ_ONLY ?? "false").toLowerCase() === "true";

export function requireLocationId(explicit?: string): string {
  const id = explicit || DEFAULT_LOCATION_ID;
  if (!id) {
    throw new Error("No locationId. Pass location_id, or set GHL_LOCATION_ID in the server environment.");
  }
  return id;
}
