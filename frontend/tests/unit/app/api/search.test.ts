import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GET as interpret } from "@/app/api/search/interpretation/route";
import { GET as suggest } from "@/app/api/search/suggestions/route";

let fetchMock: ReturnType<typeof vi.fn>;

function answer(body: unknown, status = 200) {
  fetchMock.mockResolvedValue(
    new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    }),
  );
}

function request(path: string) {
  return new Request(`http://localhost${path}`);
}

function askedFor(): URL {
  return new URL(fetchMock.mock.calls.at(-1)?.[0] as string);
}

const PAGE = {
  items: [],
  total: 0,
  page: 1,
  page_size: 4,
  pages: 0,
  search: { mode: "hybrid", degraded: false, degraded_reason: null },
};

beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("GET /api/search/suggestions", () => {
  it("asks for a handful of matches and passes on what was switched off", async () => {
    answer(PAGE);
    await suggest(request("/api/search/suggestions?q=+soap+&ignore_inferred=origin,nonsense"));

    expect(askedFor().pathname).toMatch(/\/search\/suggestions$/);
    expect(Object.fromEntries(askedFor().searchParams)).toEqual({
      q: "soap",
      ignore_inferred: "origin",
      page_size: "4",
    });
  });

  it("lets the edge keep a full answer for a while", async () => {
    answer(PAGE);
    const response = await suggest(request("/api/search/suggestions?q=soap"));

    expect(response.headers.get("Cache-Control")).toContain("s-maxage=300");
  });

  it("does not let a words-only answer outlive the moment", async () => {
    answer({ ...PAGE, search: { ...PAGE.search, mode: "lexical" } });
    const response = await suggest(request("/api/search/suggestions?q=soap"));

    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });

  it("reads contradicting prices as nothing fitting, not as an outage", async () => {
    answer({ detail: "min_price above max_price" }, 422);
    const response = await suggest(request("/api/search/suggestions?q=over+30+under+20"));

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ items: [], total: 0, mode: "filters_only" });
  });

  it("says so when the store cannot answer, without saying why", async () => {
    answer({ detail: "secret internals" }, 500);
    const response = await suggest(request("/api/search/suggestions?q=soap"));

    expect(response.status).toBe(502);
    expect(await response.text()).not.toContain("internals");
  });

  it.each(["", "?q=", "?q=%20", `?q=${"a".repeat(201)}`])(
    "turns away %j before asking the store",
    async (query) => {
      const response = await suggest(request(`/api/search/suggestions${query}`));

      expect(response.status).toBe(400);
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );
});

describe("GET /api/search/interpretation", () => {
  it("passes the reading through and lets the edge keep it", async () => {
    const reading = { language: "en", segments: [], parts: [], leftover: "soap" };
    answer(reading);
    const response = await interpret(request("/api/search/interpretation?q=soap"));

    expect(await response.json()).toEqual(reading);
    expect(response.headers.get("Cache-Control")).toContain("s-maxage=300");
  });

  it("does not keep the absence of a reading, which may only be temporary", async () => {
    answer(null);
    const response = await interpret(request("/api/search/interpretation?q=soap"));

    expect(response.status).toBe(200);
    expect(await response.json()).toBeNull();
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });
});
