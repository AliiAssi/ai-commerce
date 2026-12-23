import { describe, expect, it } from "vitest";

import type { Category, SearchMetadata, UnderstoodPart } from "@/lib/api/types";
import { catalogHref, readParams } from "@/lib/catalog-params";
import {
  effectiveValue,
  fitsOf,
  marksFor,
  partsOf,
  readingChips,
  understoodValues,
} from "@/lib/search-reading";

const SOAP: UnderstoodPart = {
  name: "category",
  value: "soap-skincare",
  label: "Soap & Skincare",
  label_ar: "صابون وعناية بالبشرة",
  state: "on",
};
const TRIPOLI: UnderstoodPart = {
  name: "origin",
  value: "tripoli",
  label: "Tripoli",
  label_ar: "طرابلس",
  state: "on",
};
const UNDER_15: UnderstoodPart = {
  name: "max_price",
  value: "15",
  label: "15",
  label_ar: "15",
  state: "on",
};

const CATEGORIES = [{ id: 1, slug: "ceramics", name: "Ceramics & Tableware" }] as Category[];

function searchParams(raw: Record<string, string> = {}) {
  return readParams({ q: "soap from Tripoli under $15", ...raw });
}

describe("marksFor", () => {
  const segments = [
    { text: "soap", names: ["category" as const] },
    { text: " from ", names: [] },
    { text: "Tripoli", names: ["origin" as const] },
  ];

  it("underlines the words that are being used", () => {
    expect(marksFor(segments, [SOAP, TRIPOLI])).toEqual([
      { text: "soap", state: "on" },
      { text: " from ", state: null },
      { text: "Tripoli", state: "on" },
    ]);
  });

  it("strikes words the shopper picked something else over", () => {
    const marks = marksFor(segments, [SOAP, { ...TRIPOLI, state: "replaced" }]);
    expect(marks[2]).toEqual({ text: "Tripoli", state: "replaced" });
  });

  it("leaves words plain once they are switched off", () => {
    const marks = marksFor(segments, [SOAP, { ...TRIPOLI, state: "off" }]);
    expect(marks[2]).toEqual({ text: "Tripoli", state: null });
  });

  it("keeps the underline on words that stand for two things while either is used", () => {
    const both = [{ text: "Tripoli soap", names: ["category" as const, "origin" as const] }];
    expect(marksFor(both, [SOAP, { ...TRIPOLI, state: "off" }])[0]?.state).toBe("on");
  });
});

describe("partsOf", () => {
  it("falls back to the plain filters an older API reports", () => {
    const search = { inferred_filters: { origin: "Tripoli" } } as unknown as SearchMetadata;
    expect(partsOf(search)).toEqual([
      { name: "origin", value: "Tripoli", label: "Tripoli", label_ar: "Tripoli", state: "on" },
    ]);
  });

  it("is empty without a search", () => {
    expect(partsOf(undefined)).toEqual([]);
  });
});

describe("readingChips", () => {
  it("offers to drop each understood part and leaves the words alone", () => {
    const chips = readingChips(searchParams(), [UNDER_15, SOAP, TRIPOLI], CATEGORIES, "en");

    expect(chips.map((chip) => chip.label)).toEqual([
      "Soap & Skincare",
      "From Tripoli",
      "Under $15",
    ]);
    expect(chips.every((chip) => chip.on)).toBe(true);
    const next = new URLSearchParams(catalogHref(chips[1]!.next).split("?")[1]);
    expect(Object.fromEntries(next)).toEqual({
      q: "soap from Tripoli under $15",
      ignore_inferred: "origin",
    });
  });

  it("offers a dropped part back", () => {
    const params = searchParams({ ignore_inferred: "origin" });
    const chips = readingChips(params, [SOAP, { ...TRIPOLI, state: "off" }], CATEGORIES, "en");

    expect(chips[1]).toMatchObject({ name: "origin", on: false, label: "From Tripoli" });
    expect(catalogHref(chips[1]!.next)).not.toContain("ignore_inferred");
  });

  it("shows the shopper's own pick over the words it replaced", () => {
    const params = searchParams({ category: "ceramics" });
    const chips = readingChips(params, [{ ...SOAP, state: "replaced" }], CATEGORIES, "en");

    expect(chips).toHaveLength(1);
    expect(chips[0]).toMatchObject({ label: "Ceramics & Tableware", on: true });
    // Taking the pick away must not quietly bring back what it replaced.
    expect(chips[0]!.next).toMatchObject({ category: "", ignoreInferred: ["category"] });
  });

  it("includes filters picked from the rail while searching", () => {
    const params = searchParams({ in_stock_only: "true" });
    expect(readingChips(params, [], CATEGORIES, "en").map((chip) => chip.label)).toEqual([
      "In stock",
    ]);
  });

  it("does not repeat a sort the shopper picked, which the sort control already shows", () => {
    expect(readingChips(searchParams({ sort: "rating" }), [], CATEGORIES, "en")).toEqual([]);
  });

  it("labels chips in the language of the search", () => {
    const chips = readingChips(searchParams(), [TRIPOLI, UNDER_15], CATEGORIES, "ar");
    expect(chips.map((chip) => chip.label)).toEqual(["من طرابلس", "تحت ١٥$"]);
  });
});

describe("effectiveValue", () => {
  it("prefers the shopper's pick, then what the words asked for", () => {
    expect(effectiveValue(searchParams({ max_price: "30" }), [UNDER_15], "max_price")).toBe(
      "30",
    );
    expect(effectiveValue(searchParams(), [UNDER_15], "max_price")).toBe("15");
    expect(effectiveValue(searchParams(), [{ ...UNDER_15, state: "off" }], "max_price")).toBe(
      "",
    );
  });
});

describe("understoodValues", () => {
  it("covers every part, whatever its state", () => {
    expect(understoodValues([SOAP, { ...TRIPOLI, state: "off" }])).toEqual({
      category: "soap-skincare",
      origin: "tripoli",
    });
  });
});

describe("fitsOf", () => {
  it("underlines only the facts a condition is actually checking", () => {
    expect(fitsOf([{ name: "origin", on: true }])).toEqual({ origin: true, price: false });
    expect(fitsOf([{ name: "min_price", on: true }])).toEqual({ origin: false, price: true });
    expect(fitsOf([{ name: "origin", on: false }])).toEqual({ origin: false, price: false });
  });
});
