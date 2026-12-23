import { describe, expect, it } from "vitest";

import { isPendingHref, optimisticCategory } from "@/lib/nav-pending";

describe("isPendingHref", () => {
  it("is false while nothing is in flight", () => {
    expect(isPendingHref(null, "/catalog?category=pantry")).toBe(false);
  });

  it("marks only the link that is actually loading", () => {
    const pending = "/catalog?category=pantry";
    expect(isPendingHref(pending, pending)).toBe(true);
    expect(isPendingHref(pending, "/catalog?category=ceramics")).toBe(false);
  });
});

describe("optimisticCategory", () => {
  it("falls back to the server's value while nothing is in flight", () => {
    expect(optimisticCategory(null, "pantry")).toBe("pantry");
  });

  it("reads the shelf the URL in flight will land on", () => {
    expect(optimisticCategory("/catalog?category=ceramics", "pantry")).toBe("ceramics");
  });

  it("clears the shelf when the pending URL browses everything", () => {
    expect(optimisticCategory("/catalog", "pantry")).toBe("");
    expect(optimisticCategory("/catalog?sort=price_asc", "pantry")).toBe("");
  });

  it("holds the current shelf while a search that may name one is on its way", () => {
    expect(optimisticCategory("/catalog?q=soap&ignore_inferred=origin", "soap-skincare")).toBe(
      "soap-skincare",
    );
  });

  it("is unaffected by other parameters moving around it", () => {
    expect(optimisticCategory("/catalog?q=olive&category=pantry&sort=price_asc", "")).toBe(
      "pantry",
    );
  });
});
