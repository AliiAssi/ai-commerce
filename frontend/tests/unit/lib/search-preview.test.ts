import { describe, expect, it } from "vitest";

import type { Product, ProductPage, SearchMetadata } from "@/lib/api/types";
import { isShareable, previewQuery, toPreview } from "@/lib/search-preview";

const SOAP = {
  id: 28,
  name: "Tripoli Olive Oil Soap",
  description: "Olive oil, water and ash. ".repeat(20),
  origin: "Tripoli, North Lebanon",
  price: "9.00",
  image_url: "https://example.test/soap.jpg",
  stock: 12,
} as Product;

function page(search: Partial<SearchMetadata>, items = [SOAP]): ProductPage {
  return {
    items,
    total: items.length,
    page: 1,
    page_size: 4,
    pages: 1,
    search: {
      query: "soap",
      language: "en",
      mode: "hybrid",
      reranked: false,
      effective_sort: "relevance",
      inferred_filters: {},
      ignored_inferred: [],
      degraded: false,
      degraded_reason: null,
      total_is_exact: true,
      ...search,
    },
  };
}

describe("toPreview", () => {
  it("sends only what a row shows", () => {
    const [item] = toPreview(page({})).items;
    expect(Object.keys(item!)).toEqual([
      "id",
      "name",
      "description",
      "origin",
      "price",
      "image_url",
    ]);
    expect(item!.description.length).toBeLessThanOrEqual(120);
  });

  it("keeps a count the catalog will agree with", () => {
    expect(toPreview(page({})).totalIsExact).toBe(true);
    expect(toPreview(page({ total_is_exact: false })).totalIsExact).toBe(false);
  });

  it("promises no numbers when only words were compared", () => {
    const preview = toPreview(
      page({ mode: "lexical", widening: { name: "origin", extra: 3 } }),
    );
    expect(preview.totalIsExact).toBe(false);
    expect(preview.widening).toEqual({ name: "origin", extra: null });
  });
});

describe("isShareable", () => {
  it("shares a full answer", () => {
    expect(isShareable(page({}))).toBe(true);
    expect(isShareable(page({ mode: "filters_only" }))).toBe(true);
  });

  it("never shares one that compared words alone, whatever the reason", () => {
    expect(isShareable(page({ mode: "lexical" }))).toBe(false);
    expect(isShareable(page({ degraded: true, degraded_reason: "reranker_unavailable" }))).toBe(
      false,
    );
  });
});

describe("previewQuery", () => {
  it("asks the same question the same way, so an answer is found again", () => {
    expect(previewQuery("soap", ["sort", "origin"])).toBe(
      previewQuery("soap", ["origin", "sort"]),
    );
    expect(previewQuery("soap", [])).toBe("q=soap");
  });
});
