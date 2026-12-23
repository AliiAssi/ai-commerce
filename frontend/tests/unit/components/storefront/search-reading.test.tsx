import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { ActiveFilters } from "@/components/storefront/active-filters";
import { SearchNote, SearchReading } from "@/components/storefront/search-reading";
import { readParams } from "@/lib/catalog-params";
import type { ReadingChip } from "@/lib/search-reading";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

const PARAMS = readParams({ q: "housewarming gift from Beirut under $30" });

const CHIPS: ReadingChip[] = [
  {
    name: "origin",
    label: "From Beirut",
    on: true,
    next: { ...PARAMS, ignoreInferred: ["origin"] },
  },
  { name: "max_price", label: "Under $30", on: false, next: PARAMS },
];

function reading(overrides: Partial<Parameters<typeof SearchReading>[0]> = {}) {
  return render(
    <SearchReading
      label="Understood"
      chips={CHIPS}
      aside="“housewarming gift” by meaning"
      lang="en"
      clearHref="/catalog"
      {...overrides}
    />,
  );
}

function linkedTo(testId: string) {
  const link = screen.getByTestId(testId);
  return Object.fromEntries(new URLSearchParams(link.getAttribute("href")?.split("?")[1]));
}

describe("SearchReading", () => {
  it("links to the same search without the condition, words untouched", () => {
    // The URL must never contradict the search box, so dropping a condition cannot edit `q`.
    reading();

    expect(linkedTo("chip-origin")).toEqual({ q: PARAMS.q, ignore_inferred: "origin" });
  });

  it("uses links, so changing a condition works without JavaScript", () => {
    reading();
    expect(screen.getByTestId("chip-origin").tagName).toBe("A");
  });

  it("says what each link does, for a dropped condition too", () => {
    reading();

    expect(screen.getByLabelText("Remove filter: From Beirut")).toBeInTheDocument();
    expect(screen.getByLabelText("Use again: Under $30")).toBeInTheDocument();
  });

  it("reads right to left for an Arabic search", () => {
    reading({ lang: "ar" });
    const row = screen.getByTestId("search-reading");

    expect(row).toHaveAttribute("dir", "rtl");
    expect(row).toHaveAttribute("lang", "ar");
  });
});

describe("SearchNote", () => {
  it("is announced, in the direction of its language", () => {
    render(
      <SearchNote lang="ar" testId="note">
        ملاحظة
      </SearchNote>,
    );

    expect(screen.getByTestId("note")).toHaveAttribute("role", "status");
    expect(screen.getByTestId("note")).toHaveAttribute("dir", "rtl");
  });
});

describe("ActiveFilters", () => {
  it("is absent when nothing is filtered", () => {
    render(<ActiveFilters chips={[]} clearHref="/catalog" />);
    expect(screen.queryByTestId("active-filters")).not.toBeInTheDocument();
  });

  it("offers to clear everything only when there is more than one thing to clear", () => {
    const { rerender } = render(<ActiveFilters chips={CHIPS} clearHref="/catalog" />);
    expect(screen.getByText("Clear all")).toBeInTheDocument();

    rerender(<ActiveFilters chips={CHIPS.slice(0, 1)} clearHref="/catalog" />);
    expect(screen.queryByText("Clear all")).not.toBeInTheDocument();
  });
});
