import type { ProductSearch } from "@/lib/api/catalog";
import { readIgnored } from "@/lib/catalog-params";

const MAX_QUERY = 200;

export const SHARED = { "Cache-Control": "public, max-age=0, s-maxage=300" };
export const UNSHARED = { "Cache-Control": "no-store" };

export function readAsk(request: Request): ProductSearch | null {
  const query = new URL(request.url).searchParams;
  const q = (query.get("q") ?? "").trim();
  if (!q || q.length > MAX_QUERY) return null;
  return { q, ignore_inferred: readIgnored(query.getAll("ignore_inferred")) };
}

export function badAsk(): Response {
  return Response.json({ error: "q is required" }, { status: 400, headers: UNSHARED });
}

export function unanswered(): Response {
  return Response.json({ error: "unavailable" }, { status: 502, headers: UNSHARED });
}
