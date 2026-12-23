import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createMemory, useLookup } from "@/lib/client/use-lookup";

let fetchMock: ReturnType<typeof vi.fn>;

function answerWith(cacheControl = "public, s-maxage=300") {
  fetchMock.mockImplementation(async (url: string) => {
    return new Response(JSON.stringify({ url }), {
      headers: { "Cache-Control": cacheControl },
    });
  });
}

function lookup(url: string | null, delay = 100) {
  const memory = createMemory<{ url: string }>();
  return renderHook(({ url, delay }) => useLookup(memory, url, delay), {
    initialProps: { url, delay } as { url: string | null; delay: number },
  });
}

async function pass(ms: number) {
  await act(() => vi.advanceTimersByTimeAsync(ms));
}

beforeEach(() => {
  vi.useFakeTimers();
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  answerWith();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("useLookup", () => {
  it("waits for the question to settle, then asks once", async () => {
    const { rerender, result } = lookup("/a");
    await pass(60);
    rerender({ url: "/ab", delay: 100 });
    await pass(60);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.current.pending).toBe(true);

    await pass(60);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.current).toMatchObject({ value: { url: "/ab" }, pending: false });
  });

  it("keeps the last answer to show while the next one is on its way", async () => {
    const { rerender, result } = lookup("/a");
    await pass(100);
    rerender({ url: "/b", delay: 100 });

    expect(result.current).toMatchObject({
      value: undefined,
      latest: { url: "/a" },
      pending: true,
    });
  });

  it("forgets the last answer once nothing is being asked", async () => {
    const { rerender, result } = lookup("/a");
    await pass(100);
    rerender({ url: null, delay: 100 });
    rerender({ url: "/b", delay: 100 });

    expect(result.current.latest).toBeUndefined();
  });

  it("answers a question it has already asked at once", async () => {
    const { rerender, result } = lookup("/a");
    await pass(100);
    rerender({ url: "/b", delay: 100 });
    await pass(100);
    rerender({ url: "/a", delay: 100 });

    expect(result.current).toMatchObject({ value: { url: "/a" }, pending: false });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("asks again when the server said not to keep the answer", async () => {
    answerWith("no-store");
    const { rerender, result } = lookup("/a");
    await pass(100);
    expect(result.current).toMatchObject({ value: { url: "/a" }, failed: false });

    rerender({ url: null, delay: 100 });
    rerender({ url: "/a", delay: 100 });
    await pass(100);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("drops an answer that arrives after the question changed", async () => {
    let finish: (response: Response) => void = () => {};
    fetchMock.mockReturnValueOnce(new Promise<Response>((resolve) => (finish = resolve)));
    const { rerender, result } = lookup("/slow", 0);
    await pass(0);
    rerender({ url: "/next", delay: 100 });
    finish(new Response(JSON.stringify({ url: "/slow" })));
    await pass(0);

    expect(result.current).toMatchObject({ value: undefined, pending: true });
  });

  it("reports a failure without pretending to an answer", async () => {
    fetchMock.mockResolvedValue(new Response("{}", { status: 502 }));
    const { result } = lookup("/a");
    await pass(100);

    expect(result.current).toEqual({
      value: undefined,
      latest: undefined,
      pending: false,
      failed: true,
    });
  });
});
