import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SearchBox } from "@/components/search/search-box";
import type { InferredName, SearchUnderstanding, UnderstoodPart } from "@/lib/api/types";
import type { SearchPreview } from "@/lib/search-preview";

const push = vi.fn();

vi.mock("next/navigation", () => ({
  usePathname: () => "/",
  useRouter: () => ({ push }),
  useSearchParams: () => new URLSearchParams(),
}));

let previews: (q: string, ignored: string[]) => Partial<SearchPreview> | number;
let asked: string[];

function part(name: InferredName, value: string, label: string): UnderstoodPart {
  return { name, value, label, label_ar: label, state: "on" };
}

/** Reads "from <Town>" the way the parser does, which is all these tests need. */
function read(q: string, ignored: string[]): SearchUnderstanding {
  const [, before = q, town] = /^(.*?from )(\S+)/i.exec(q) ?? [];
  if (!town) {
    return { language: "en", segments: [{ text: q, names: [] }], parts: [], leftover: q };
  }
  const state = ignored.includes("origin") ? "off" : "on";
  return {
    language: "en",
    segments: [
      { text: before, names: [] },
      { text: town, names: ["origin"] },
      ...(q.length > before.length + town.length
        ? [{ text: q.slice(before.length + town.length), names: [] }]
        : []),
    ],
    parts: [{ ...part("origin", town.toLowerCase(), town), state }],
    leftover: "",
  };
}

const ROWS = [
  { id: 28, name: "Olive Oil Soap", description: "", origin: "Tripoli", price: "9.00" },
  { id: 29, name: "Laurel Soap", description: "", origin: "Tripoli", price: "14.00" },
].map((row) => ({ ...row, image_url: null }));

const FOUND: SearchPreview = {
  items: ROWS,
  total: 2,
  totalIsExact: true,
  mode: "hybrid",
  unmatched: "",
  understanding: null,
  widening: null,
};

beforeEach(() => {
  vi.useFakeTimers();
  push.mockClear();
  asked = [];
  previews = () => ({});
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string) => {
      asked.push(path);
      const url = new URL(path, "http://localhost");
      const q = url.searchParams.get("q") ?? "";
      const ignored = (url.searchParams.get("ignore_inferred") ?? "").split(",");
      // `no-store` keeps one test's answers out of the next one's.
      const headers = { "Cache-Control": "no-store" };
      if (url.pathname.endsWith("interpretation")) {
        return new Response(JSON.stringify(read(q, ignored)), { headers });
      }
      const found = previews(q, ignored);
      if (typeof found === "number") return new Response("{}", { status: found, headers });
      return new Response(JSON.stringify({ ...FOUND, ...found }), { headers });
    }),
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const field = () => screen.getByTestId<HTMLInputElement>("header-search");
const panel = () => screen.queryByTestId("search-panel");
/** In steps, because one answer can lead to the next question. */
async function settle() {
  for (let step = 0; step < 10; step += 1) {
    await act(() => vi.advanceTimersByTimeAsync(100));
  }
}
const underlined = () =>
  [...document.querySelectorAll(".search-ghost .marked")].map((mark) => mark.textContent);

async function typed(text: string) {
  act(() => field().focus());
  fireEvent.change(field(), { target: { value: text } });
  await settle();
}

describe("SearchBox as a form", () => {
  it("is a plain GET form, so it works before the page is interactive", () => {
    render(<SearchBox query="soap" assistant />);
    const form = screen.getByRole("search");

    expect(form).toHaveAttribute("action", "/catalog");
    expect(form).toHaveAttribute("method", "get");
    expect(field()).toHaveAttribute("name", "q");
    expect(field()).toHaveValue("soap");
  });

  it("lets either language run in its own direction", () => {
    render(<SearchBox assistant />);
    expect(field()).toHaveAttribute("dir", "auto");
  });

  it("goes to the results with what was switched off", async () => {
    render(<SearchBox query="soap from Tripoli" ignored={["origin"]} assistant />);
    await settle();
    fireEvent.submit(screen.getByRole("search"));

    expect(push).toHaveBeenCalledWith("/catalog?q=soap+from+Tripoli&ignore_inferred=origin");
  });
});

describe("marking words", () => {
  it("underlines what was understood, before the panel is ever opened", async () => {
    render(<SearchBox query="soap from Tripoli" assistant />);
    await settle();

    expect(underlined()).toEqual(["Tripoli"]);
    expect(panel()).not.toBeInTheDocument();
    expect(asked.some((path) => path.includes("suggestions"))).toBe(false);
  });

  it("keeps the underline while more words are typed", async () => {
    render(<SearchBox query="soap from Tripoli" assistant />);
    await settle();
    fireEvent.change(field(), { target: { value: "soap from Tripoli for a" } });

    expect(underlined()).toEqual(["Tripoli"]);
  });
});

describe("the panel", () => {
  it("offers example searches while the field is empty", async () => {
    render(<SearchBox assistant />);
    act(() => field().focus());

    const examples = screen.getByRole("listbox", { name: "Example searches" });
    expect(within(examples).getAllByRole("option")).toHaveLength(4);
    expect(asked).toEqual([]);
  });

  it("searches an example when it is picked", async () => {
    render(<SearchBox assistant />);
    act(() => field().focus());
    fireEvent.click(screen.getByText("something sweet for guests"));
    await settle();

    expect(field()).toHaveValue("something sweet for guests");
    expect(screen.getByText("Olive Oil Soap")).toBeInTheDocument();
  });

  it("shows what was understood and what fits it", async () => {
    render(<SearchBox assistant />);
    await typed("soap from Tripoli");

    expect(screen.getByRole("button", { name: "From Tripoli" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getAllByRole("option").map((row) => row.getAttribute("href"))).toEqual([
      "/products/28",
      "/products/29",
    ]);
    expect(screen.getByRole("button", { name: "See both in the catalog" })).toHaveAttribute(
      "type",
      "submit",
    );
    expect(screen.getByRole("status")).toHaveTextContent("Understood: From Tripoli. 2 goods.");
  });

  it("switches a condition off without touching the words", async () => {
    render(<SearchBox assistant />);
    await typed("soap from Tripoli");
    fireEvent.click(screen.getByRole("button", { name: "From Tripoli" }));
    await settle();

    expect(field()).toHaveValue("soap from Tripoli");
    expect(underlined()).toEqual([]);
    expect(screen.getByRole("button", { name: "From Tripoli" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    expect(asked.at(-1)).toContain("ignore_inferred=origin");
  });

  it("does not hold a switched-off place against the next one typed", async () => {
    render(<SearchBox assistant />);
    await typed("soap from Tripoli");
    fireEvent.click(screen.getByRole("button", { name: "From Tripoli" }));
    await settle();
    await typed("soap from Beirut");

    expect(screen.getByRole("button", { name: "From Beirut" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("offers the condition that keeps the most out", async () => {
    previews = (_, ignored) =>
      ignored.includes("origin") ? { total: 3 } : { widening: { name: "origin", extra: 1 } };
    render(<SearchBox assistant />);
    await typed("soap from Tripoli");
    fireEvent.click(screen.getByText("1 more if it can come from anywhere"));
    await settle();

    expect(screen.getByRole("button", { name: "From Tripoli" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    expect(screen.getByText("See all 3 in the catalog")).toBeInTheDocument();
  });
});

describe("when nothing comes back", () => {
  it("says the store has nothing and offers a way on", async () => {
    previews = () => ({ items: [], total: 0 });
    render(<SearchBox assistant />);
    await typed("blorptang");

    expect(
      screen.getByText("Nothing in the store fits “blorptang”.", { ignore: "[role=status]" }),
    ).toBeInTheDocument();
    const ask = screen.getByRole("button", { name: "Ask the assistant instead" });
    expect(ask).toHaveAttribute("data-chat-draft", "blorptang");
    expect(screen.queryByText(/in the catalog/)).not.toBeInTheDocument();
  });

  it("does not offer an assistant that is switched off", async () => {
    previews = () => ({ items: [], total: 0 });
    render(<SearchBox assistant={false} />);
    await typed("blorptang");

    expect(screen.queryByText("Ask the assistant instead")).not.toBeInTheDocument();
  });

  it.each([
    ["only words were compared", { items: [], total: 0, mode: "lexical" as const }],
    ["the preview failed", 502],
  ])("never claims the store has nothing when %s", async (_, found) => {
    previews = () => found;
    render(<SearchBox assistant />);
    await typed("something sweet");

    expect(screen.queryByText(/Nothing in the store/)).not.toBeInTheDocument();
    expect(screen.getByText("No preview")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Search the catalog" })).toBeInTheDocument();
    expect(screen.queryAllByRole("option")).toEqual([]);
  });
});

describe("the keyboard", () => {
  it("moves through the rows and back to the field", async () => {
    render(<SearchBox assistant />);
    await typed("soap");
    const pointedAt = () => {
      const id = field().getAttribute("aria-activedescendant");
      return id && document.getElementById(id)?.getAttribute("href");
    };

    fireEvent.keyDown(field(), { key: "ArrowDown" });
    expect(pointedAt()).toBe("/products/28");
    fireEvent.keyDown(field(), { key: "ArrowDown" });
    expect(pointedAt()).toBe("/products/29");
    fireEvent.keyDown(field(), { key: "ArrowDown" });
    expect(pointedAt()).toBeNull();
    fireEvent.keyDown(field(), { key: "ArrowUp" });
    expect(pointedAt()).toBe("/products/29");
  });

  it("closes on Escape first and clears the field second", async () => {
    render(<SearchBox assistant />);
    await typed("soap");

    fireEvent.keyDown(field(), { key: "Escape" });
    expect(panel()).not.toBeInTheDocument();
    expect(field()).toHaveValue("soap");

    fireEvent.keyDown(field(), { key: "Escape" });
    expect(field()).toHaveValue("");
    expect(panel()).not.toBeInTheDocument();
  });

  it("closes from a condition too, and gives the field back", async () => {
    render(<SearchBox assistant />);
    await typed("soap from Tripoli");
    const chip = screen.getByRole("button", { name: "From Tripoli" });
    act(() => chip.focus());
    expect(panel()).toBeInTheDocument();

    fireEvent.keyDown(chip, { key: "Escape" });
    expect(panel()).not.toBeInTheDocument();
    expect(field()).toHaveFocus();
  });

  it("leaves the keys alone while a word is being composed", async () => {
    render(<SearchBox assistant />);
    await typed("soap");
    fireEvent.keyDown(field(), { key: "Escape", isComposing: true });

    expect(panel()).toBeInTheDocument();
  });

  it("closes once focus moves on", async () => {
    render(
      <>
        <SearchBox assistant />
        <a href="/cart">Cart</a>
      </>,
    );
    await typed("soap");
    act(() => screen.getByText("Cart").focus());

    expect(panel()).not.toBeInTheDocument();
  });
});
