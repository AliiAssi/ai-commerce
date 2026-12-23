import { describe, expect, it } from "vitest";

import {
  type CatalogParams,
  catalogHref,
  choose,
  chooseSort,
  clearsSearch,
  countFilters,
  isImpossibleRange,
  readIgnored,
  readParams,
  toQuery,
} from "@/lib/catalog-params";

function params(overrides: Partial<CatalogParams> = {}): CatalogParams {
  return { ...readParams({}), ...overrides };
}

describe("readParams", () => {
  it("reads every filter out of the URL", () => {
    expect(
      readParams({
        q: " soap ",
        category: "soap-skincare",
        origin: "Tripoli",
        min_price: "5",
        max_price: "15",
        in_stock_only: "true",
        sort: "price_asc",
        ignore_inferred: "origin,max_price",
        page: "3",
      }),
    ).toEqual({
      q: "soap",
      category: "soap-skincare",
      origin: "Tripoli",
      minPrice: "5",
      maxPrice: "15",
      inStockOnly: true,
      sort: "price_asc",
      ignoreInferred: ["origin", "max_price"],
      page: 3,
    });
  });

  it("says no sort was chosen when none was, so a search can apply one it understood", () => {
    // Sending the default as if it had been picked is what once made "cheapest soap" show a
    // "lowest price" chip over a list that was not sorted by price.
    expect(readParams({ q: "cheapest soap" }).sort).toBeNull();
    expect(readParams({}).sort).toBeNull();
  });

  it("keeps a sort the shopper did choose, the default included", () => {
    expect(readParams({ q: "cheapest soap", sort: "relevance" }).sort).toBe("relevance");
    expect(readParams({ q: "soap", sort: "newest" }).sort).toBe("newest");
  });

  it("drops a sort that means nothing here", () => {
    expect(readParams({ sort: "relevance" }).sort).toBeNull();
    expect(readParams({ sort: "newest" }).sort).toBeNull();
    expect(readParams({ q: "soap", sort: "sideways" }).sort).toBeNull();
  });

  it("drops a price that is not one, and a page before the first", () => {
    const read = readParams({ min_price: "abc", max_price: "-5", page: "0" });
    expect(read).toMatchObject({ minPrice: "", maxPrice: "", page: 1 });
  });
});

describe("readIgnored", () => {
  it("reads repeated and comma-separated names, dropping repeats and unknown ones", () => {
    expect(readIgnored(["origin,sort", "origin", "nonsense"])).toEqual(["origin", "sort"]);
  });

  it("is empty when nothing is ignored", () => {
    expect(readIgnored(undefined)).toEqual([]);
    expect(readIgnored("")).toEqual([]);
  });
});

describe("toQuery", () => {
  it("round-trips everything but the page", () => {
    const raw = {
      q: "soap",
      category: "soap-skincare",
      origin: "Tripoli",
      min_price: "5",
      max_price: "15",
      in_stock_only: "true",
      sort: "price_asc",
      ignore_inferred: "origin",
    };
    expect(Object.fromEntries(toQuery(readParams({ ...raw, page: "4" })))).toEqual(raw);
  });

  it("leaves suppressed inferences behind when there is no query to infer from", () => {
    expect(toQuery(params({ ignoreInferred: ["origin"] })).toString()).toBe("");
  });
});

describe("catalogHref", () => {
  it("is the bare catalog when nothing is asked for", () => {
    expect(catalogHref()).toBe("/catalog");
    expect(catalogHref({ q: "" })).toBe("/catalog");
  });

  it("encodes either language", () => {
    const href = catalogHref({ q: "زجاج من الجنوب" });
    expect(new URLSearchParams(href.split("?")[1]).get("q")).toBe("زجاج من الجنوب");
  });
});

describe("clearsSearch", () => {
  it("drops the words and what only they gave meaning to, keeping the filters", () => {
    const cleared = clearsSearch(
      params({
        q: "soap",
        maxPrice: "30",
        sort: "relevance",
        ignoreInferred: ["origin"],
      }),
    );
    expect(catalogHref(cleared)).toBe("/catalog?max_price=30");
  });
});

describe("choose", () => {
  const search = params({ q: "soap from Tripoli under $15" });
  const understood = { category: "soap-skincare", origin: "tripoli", max_price: "15" };

  it("overrides a value the words asked for", () => {
    const next = choose(search, understood, "max_price", "30");
    expect(next).toMatchObject({ maxPrice: "30", ignoreInferred: [] });
  });

  it("leaves a value the words already ask for to the words", () => {
    expect(choose(search, understood, "max_price", "15.00")).toEqual(search);
  });

  it("says so when an understood value is cleared, or the search would apply it again", () => {
    const next = choose(search, understood, "max_price", "");
    expect(next).toMatchObject({ maxPrice: "", ignoreInferred: ["max_price"] });
  });

  it("gives an understood value back to the words", () => {
    const without = { ...search, ignoreInferred: ["origin" as const] };
    expect(choose(without, understood, "origin", "tripoli")).toEqual(search);
  });

  it("clears a value the words never mentioned without leaving a trace", () => {
    const next = choose({ ...search, inStockOnly: true }, understood, "in_stock_only", "");
    expect(next).toEqual(search);
  });

  it("never carries on a page number", () => {
    expect(catalogHref(choose({ ...search, page: 4 }, understood, "origin", ""))).not.toContain(
      "page",
    );
  });
});

describe("chooseSort", () => {
  const search = params({ q: "cheapest soap" });

  it("writes a sort the words did not ask for", () => {
    expect(chooseSort(search, { sort: "price_asc" }, "rating").sort).toBe("rating");
  });

  it("sets an understood sort aside when the shopper goes back to the best match", () => {
    expect(chooseSort(search, { sort: "price_asc" }, "relevance")).toMatchObject({
      sort: null,
      ignoreInferred: ["sort"],
    });
  });

  it("keeps the default out of the URL when nothing else was understood", () => {
    expect(catalogHref(chooseSort(params({ q: "soap" }), {}, "relevance"))).toBe(
      "/catalog?q=soap",
    );
  });
});

describe("countFilters", () => {
  it("counts what the shopper picked, not how it is sorted", () => {
    expect(
      countFilters(params({ category: "pantry", inStockOnly: true, sort: "rating" })),
    ).toBe(2);
  });
});

describe("isImpossibleRange", () => {
  it("compares the bounds as numbers", () => {
    expect(isImpossibleRange(params({ minPrice: "30", maxPrice: "20" }))).toBe(true);
    expect(isImpossibleRange(params({ minPrice: "9", maxPrice: "20" }))).toBe(false);
    expect(isImpossibleRange(params({ minPrice: "30" }))).toBe(false);
  });
});
