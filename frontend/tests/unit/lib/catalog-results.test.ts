import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Category } from "@/lib/api/types";
import { readParams } from "@/lib/catalog-params";
import { loadCatalog } from "@/lib/catalog-results";

const CATEGORIES = Promise.resolve([
  { id: 1, slug: "ceramics", name: "Ceramics & Tableware" },
] as Category[]);

const READING = {
  language: "en",
  segments: [{ text: "over $30", names: ["min_price"] }],
  parts: [{ name: "min_price", value: "30", label: "30", label_ar: "30", state: "on" }],
  leftover: "",
};

const PAGE = { items: [], total: 0, page: 1, page_size: 12, pages: 0 };

const SEARCH = {
  query: "soap",
  language: "en",
  mode: "hybrid",
  reranked: false,
  effective_sort: "relevance",
  inferred_filters: {},
  ignored_inferred: [],
  degraded: false,
  degraded_reason: null,
};

let respond: (url: URL) => { status?: number; body: unknown };
let asked: URL[];

beforeEach(() => {
  asked = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) => {
      const url = new URL(input);
      asked.push(url);
      const { status = 200, body } = respond(url);
      return new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" },
      });
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("loadCatalog", () => {
  it("sends a sort only when the shopper chose one", async () => {
    respond = () => ({ body: { ...PAGE, search: SEARCH } });
    await loadCatalog(readParams({ q: "cheapest soap" }), CATEGORIES);
    expect(asked[0]?.searchParams.has("sort")).toBe(false);

    await loadCatalog(readParams({ q: "cheapest soap", sort: "rating" }), CATEGORIES);
    expect(asked[1]?.searchParams.get("sort")).toBe("rating");
  });

  it("uses the reading that came with the results", async () => {
    respond = () => ({ body: { ...PAGE, search: { ...SEARCH, understanding: READING } } });
    const results = await loadCatalog(readParams({ q: "over $30" }), CATEGORIES);

    expect(results.chips.map((chip) => chip.label)).toEqual(["Over $30"]);
    expect(asked).toHaveLength(1);
  });

  it("still says how a refused search was read, since that is the way out of it", async () => {
    respond = (url) =>
      url.pathname.endsWith("/interpretation")
        ? { body: READING }
        : { status: 422, body: { detail: "min_price above max_price" } };
    const params = readParams({ q: "over $30", max_price: "20" });
    const results = await loadCatalog(params, CATEGORIES);

    expect(results.page.total).toBe(0);
    expect(results.chips.map((chip) => chip.label)).toEqual(["Over $30", "Under $20"]);
  });

  it("answers an impossible range without asking the store for it", async () => {
    respond = () => ({ body: PAGE });
    const params = readParams({ min_price: "30", max_price: "20" });
    const results = await loadCatalog(params, CATEGORIES);

    expect(results.page.items).toEqual([]);
    expect(asked).toEqual([]);
  });

  it("does not hide an outage", async () => {
    respond = () => ({ status: 500, body: { detail: "boom" } });
    await expect(loadCatalog(readParams({ q: "soap" }), CATEGORIES)).rejects.toThrow();
  });

  it("speaks Arabic for an Arabic search, whatever answered it", async () => {
    respond = () => ({ body: { ...PAGE, search: { ...SEARCH, language: "ar" } } });
    expect((await loadCatalog(readParams({ q: "صابون" }), CATEGORIES)).lang).toBe("ar");

    respond = () => ({ body: PAGE });
    expect((await loadCatalog(readParams({ q: "صابون" }), CATEGORIES)).lang).toBe("ar");
  });
});
