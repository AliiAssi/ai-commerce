import { describe, expect, it } from "vitest";

import type { SearchMetadata, SearchMode } from "@/lib/api/types";
import {
  announcement,
  copyDir,
  copyFor,
  copyLang,
  goodsLabel,
  guessLang,
  isFaultDegradation,
  partLabel,
  readingAside,
  readingLabel,
  SEARCH_EXAMPLES,
  seeAllLabel,
  wideningLabel,
} from "@/lib/search-copy";

function metadata(overrides: Partial<SearchMetadata> = {}): SearchMetadata {
  return {
    query: "olive oil",
    language: "en",
    mode: "lexical",
    reranked: false,
    effective_sort: "relevance",
    inferred_filters: {},
    ignored_inferred: [],
    degraded: false,
    degraded_reason: null,
    ...overrides,
  };
}

function part(name: Parameters<typeof partLabel>[0]["name"], value: string, label = value) {
  return { name, value, label, label_ar: label };
}

describe("copyLang", () => {
  it("follows the detected query language", () => {
    expect(copyLang("ar")).toBe("ar");
    expect(copyLang("en")).toBe("en");
  });

  it("reads mixed queries as English, the storefront's own language", () => {
    expect(copyLang("mixed")).toBe("en");
  });

  it("falls back to English when there is no search metadata at all", () => {
    expect(copyLang(undefined)).toBe("en");
  });
});

describe("guessLang", () => {
  it("reads the script while the parser has not answered yet", () => {
    expect(guessLang("صابون")).toBe("ar");
    expect(guessLang("soap")).toBe("en");
    expect(guessLang("soap صابون")).toBe("en");
    expect(guessLang("")).toBe("en");
  });
});

describe("copyDir", () => {
  it("flips direction for Arabic copy", () => {
    expect(copyDir("ar")).toBe("rtl");
    expect(copyDir("en")).toBe("ltr");
  });
});

describe("partLabel", () => {
  it("names each condition in English", () => {
    expect(partLabel(part("category", "soap-skincare", "Soap & Skincare"), "en")).toBe(
      "Soap & Skincare",
    );
    expect(partLabel(part("origin", "beirut", "Beirut"), "en")).toBe("From Beirut");
    expect(partLabel(part("min_price", "12.5"), "en")).toBe("Over $12.50");
    expect(partLabel(part("max_price", "30.00"), "en")).toBe("Under $30");
    expect(partLabel(part("in_stock_only", "true"), "en")).toBe("In stock");
    expect(partLabel(part("sort", "price_asc"), "en")).toBe("Lowest price first");
  });

  it("names each condition in Arabic, with Arabic digits and the Arabic place", () => {
    const origin = { name: "origin", value: "tripoli", label: "Tripoli", label_ar: "طرابلس" };
    expect(partLabel({ ...origin, name: "origin" }, "ar")).toBe("من طرابلس");
    expect(partLabel(part("max_price", "50"), "ar")).toBe("تحت ٥٠$");
    expect(partLabel(part("sort", "price_desc"), "ar")).toBe("الأغلى أولاً");
  });
});

describe("goodsLabel", () => {
  it("counts in English", () => {
    expect([0, 1, 2].map((n) => goodsLabel(n, "en"))).toEqual(["0 goods", "1 good", "2 goods"]);
  });

  it("uses the right Arabic form for each count", () => {
    expect([1, 2, 3, 10, 11, 100].map((n) => goodsLabel(n, "ar"))).toEqual([
      "منتج واحد",
      "منتجان",
      "٣ منتجات",
      "١٠ منتجات",
      "١١ منتجاً",
      "١٠٠ منتج",
    ]);
  });
});

describe("seeAllLabel", () => {
  it("counts only when the count will still hold in the catalog", () => {
    expect(seeAllLabel(8, true, "en")).toBe("See all 8 in the catalog");
    expect(seeAllLabel(2, true, "en")).toBe("See both in the catalog");
    expect(seeAllLabel(1, true, "en")).toBe("See it in the catalog");
    expect(seeAllLabel(8, false, "en")).toBe("See all in the catalog");
    expect(seeAllLabel(8, true, "ar")).toBe("عرض كل النتائج (٨)");
    expect(seeAllLabel(8, false, "ar")).toBe("عرض كل النتائج");
  });
});

describe("wideningLabel", () => {
  const at = (total: number, lang: "en" | "ar" = "en") => ({ total, label: "Ceramics", lang });

  it("says what taking the condition away would add", () => {
    expect(wideningLabel({ name: "origin", extra: 1 }, at(2))).toBe(
      "1 more if it can come from anywhere",
    );
    expect(wideningLabel({ name: "origin", extra: 4 }, at(2))).toBe(
      "4 more if they can come from anywhere",
    );
    expect(wideningLabel({ name: "category", extra: 3 }, at(2))).toBe(
      "3 more outside Ceramics",
    );
    expect(wideningLabel({ name: "max_price", extra: 1 }, at(2, "ar"))).toBe(
      "منتج آخر بأي سعر",
    );
  });

  it("does not say more when there is nothing yet", () => {
    expect(wideningLabel({ name: "max_price", extra: 1 }, at(0))).toBe("1 good at any price");
  });

  it("offers the change without a number when the number would be a guess", () => {
    expect(wideningLabel({ name: "origin", extra: null }, at(2))).toBe("Try it from anywhere");
  });

  it("has nothing to say about a sort", () => {
    expect(wideningLabel({ name: "sort", extra: 3 }, at(2))).toBeNull();
  });
});

describe("readingLabel", () => {
  const of = (query: string, total: number | null, mode?: SearchMode, understood = false) =>
    readingLabel({ query, understood, total, mode }, "en");

  it("says the words were understood whenever any of them were", () => {
    expect(of("soap from Tripoli", 0, "hybrid", true)).toBe("Understood");
  });

  it("claims a match by meaning only when meaning was compared", () => {
    expect(of("something sweet for guests", 8, "hybrid")).toBe("Matched by meaning");
    expect(of("something sweet for guests", 8, "lexical")).toBe("Closest matches");
    expect(of("zaatar", 3, "hybrid")).toBe("Closest matches");
  });

  it("tells waiting from finding nothing", () => {
    expect(of("zaatar", null)).toBe("Searching");
    expect(of("zaatar", 0, "hybrid")).toBe("No match");
  });
});

describe("readingAside", () => {
  const base = {
    query: "copper gifts from Baalbek",
    leftover: "copper gifts",
    unmatched: "",
    total: 5,
    mode: "hybrid" as SearchMode,
    hasParts: true,
  };

  it("says how the rest of the words were used", () => {
    expect(readingAside(base, "en")).toBe("“copper gifts” by meaning");
    expect(readingAside({ ...base, mode: "lexical" }, "en")).toBe("“copper gifts” by keyword");
  });

  it("says when they matched nothing", () => {
    expect(readingAside({ ...base, unmatched: "blorptang" }, "en")).toBe(
      "nothing matched “blorptang”",
    );
  });

  it("is quiet when every word was understood or nothing was found", () => {
    expect(readingAside({ ...base, leftover: "" }, "en")).toBe("");
    expect(readingAside({ ...base, total: 0 }, "en")).toBe("");
  });

  it("suggests how to narrow a loose description", () => {
    const loose = { ...base, query: "something sweet for guests", hasParts: false };
    expect(readingAside(loose, "en")).toBe("Add a place or a price to narrow it.");
  });
});

describe("announcement", () => {
  it("reads out what was understood and how much was found", () => {
    expect(
      announcement({ labels: ["From Tripoli"], total: 2, exact: true, query: "x" }, "en"),
    ).toBe("Understood: From Tripoli. 2 goods.");
  });

  it("does not report nothing when nothing could be previewed", () => {
    expect(announcement({ labels: [], total: null, exact: false, query: "x" }, "en")).toBe(
      "Search the catalog to see what fits.",
    );
  });
});

describe("isFaultDegradation", () => {
  it("is false when nothing degraded", () => {
    expect(isFaultDegradation(metadata())).toBe(false);
    expect(isFaultDegradation(undefined)).toBe(false);
  });

  it("is false when smart search is merely switched off", () => {
    // Telling the shopper "currently unavailable" on every search would be untrue, and a
    // warning seen every time is a warning nobody reads.
    expect(
      isFaultDegradation(metadata({ degraded: true, degraded_reason: "feature_disabled" })),
    ).toBe(false);
  });

  it.each(["search_unavailable", "embedding_unavailable", "index_incomplete"] as const)(
    "is true for %s, which left only the words to compare",
    (reason) => {
      expect(isFaultDegradation(metadata({ degraded: true, degraded_reason: reason }))).toBe(
        true,
      );
    },
  );

  it("is false when only the final ordering was skipped", () => {
    // Those results were still matched by meaning, which is what the notice would deny.
    expect(
      isFaultDegradation(
        metadata({ mode: "hybrid", degraded: true, degraded_reason: "reranker_unavailable" }),
      ),
    ).toBe(false);
  });
});

describe("the example searches", () => {
  it("never end up reading differently from their own underlines", () => {
    for (const { query, marks } of SEARCH_EXAMPLES) {
      expect(marks.map((mark) => mark.text).join("")).toBe(query);
    }
  });

  it("show both languages", () => {
    expect(new Set(SEARCH_EXAMPLES.map((example) => example.lang))).toEqual(
      new Set(["en", "ar"]),
    );
  });
});

describe("customer-facing copy", () => {
  const PROVIDER_WORDS = [
    "ollama",
    "gemini",
    "pgvector",
    "embedding",
    "vector",
    "rerank",
    "api",
    "token",
    "500",
    "timeout",
    "exception",
  ];

  function everyString(lang: "en" | "ar"): string {
    return JSON.stringify(copyFor(lang), (_, value: unknown) =>
      typeof value === "function" ? (value as (words: string) => string)("…") : value,
    ).toLowerCase();
  }

  for (const lang of ["en", "ar"] as const) {
    it(`names no provider or internal detail in ${lang}`, () => {
      const text = everyString(lang);
      for (const word of PROVIDER_WORDS) expect(text).not.toContain(word);
    });

    it(`tells the empty states apart in ${lang}`, () => {
      const copy = copyFor(lang);
      const states = [
        copy.nothingMatches.title("x"),
        copy.tooNarrow.title,
        copy.degradedEmpty.title,
      ];
      expect(new Set(states).size).toBe(3);
      expect(copy.tooFiltered.body).not.toBe(copy.tooNarrow.body);
    });
  }

  it("uses Arabic script for Arabic copy", () => {
    expect(copyFor("ar").tooNarrow.title).toMatch(/[؀-ۿ]/);
  });
});
