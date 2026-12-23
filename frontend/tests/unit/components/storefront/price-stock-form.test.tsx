import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { PriceStockForm } from "@/components/storefront/price-stock-form";
import { readParams } from "@/lib/catalog-params";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

const SEARCH = readParams({ q: "soap under $15", category: "soap-skincare", page: "2" });

function form(overrides: Partial<Parameters<typeof PriceStockForm>[0]> = {}) {
  const { container } = render(
    <PriceStockForm
      params={SEARCH}
      understood={{ max_price: "15" }}
      minPrice=""
      maxPrice="15"
      inStockOnly={false}
      {...overrides}
    />,
  );
  return container.querySelector("form")!;
}

function apply(changes: Record<string, string>) {
  for (const [label, value] of Object.entries(changes)) {
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  }
  fireEvent.click(screen.getByRole("button", { name: "Apply" }));
  const href = push.mock.calls.at(-1)?.[0] as string;
  return Object.fromEntries(new URLSearchParams(href.split("?")[1]));
}

beforeEach(() => push.mockClear());

describe("PriceStockForm", () => {
  it("still submits by itself, carrying the search along", () => {
    const element = form();
    const sent = Object.fromEntries(new FormData(element) as unknown as [string, string][]);

    expect(element).toHaveAttribute("method", "get");
    expect(sent).toMatchObject({ q: "soap under $15", category: "soap-skincare" });
    expect(sent).not.toHaveProperty("page");
  });

  it("shows the price the words asked for and leaves it to them", () => {
    form();
    expect(screen.getByLabelText("Maximum price")).toHaveValue(15);

    expect(apply({ "Minimum price": "5" })).toEqual({
      q: "soap under $15",
      category: "soap-skincare",
      min_price: "5",
    });
  });

  it("sets the understood price aside when its box is emptied", () => {
    // Without this the search would read "under $15" again and the box would refill itself.
    form();
    expect(apply({ "Maximum price": "" })).toEqual({
      q: "soap under $15",
      category: "soap-skincare",
      ignore_inferred: "max_price",
    });
  });

  it("lets a price typed here win over the words", () => {
    form();
    expect(apply({ "Maximum price": "40" })).toMatchObject({ max_price: "40" });
  });

  it("takes nothing in while the search may still replace it", () => {
    form({ waiting: true });

    expect(screen.getByLabelText("Minimum price")).toBeDisabled();
    expect(screen.getByLabelText("Maximum price")).toBeDisabled();
    expect(screen.getByLabelText("In stock only")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Apply" })).toBeDisabled();
  });

  it("applies the stock filter", () => {
    form();
    fireEvent.click(screen.getByLabelText("In stock only"));
    expect(apply({})).toMatchObject({ in_stock_only: "true" });
  });
});
