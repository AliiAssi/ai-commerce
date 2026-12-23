import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { SortSelect } from "@/components/storefront/sort-select";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

const HREFS = { newest: "/catalog", price_asc: "/catalog?sort=price_asc" };

beforeEach(() => push.mockClear());

describe("SortSelect", () => {
  it("goes where the page says each choice leads", () => {
    render(<SortSelect value="newest" hrefs={HREFS} />);
    fireEvent.change(screen.getByLabelText("Sort products"), {
      target: { value: "price_asc" },
    });

    expect(push).toHaveBeenCalledWith("/catalog?sort=price_asc");
  });

  it("is not offered while the search may still set the order itself", () => {
    render(<SortSelect value="relevance" hrefs={HREFS} hasQuery waiting />);

    expect(screen.getByLabelText("Sort products")).toBeDisabled();
  });
});
