"use client";

import { useEffect, useState } from "react";

const MAX_REMEMBERED = 80;

export interface Lookup<T> {
  /** The answer to exactly this question, once there is one. */
  value: T | undefined;
  /** The last answer, to keep on screen while the next one is on its way. */
  latest: T | undefined;
  pending: boolean;
  failed: boolean;
}

type Answered<T> = { url: string; ok: true; value: T } | { url: string; ok: false };

export function createMemory<T>(): Map<string, T> {
  return new Map();
}

function remember<T>(memory: Map<string, T>, url: string, value: T) {
  if (memory.size >= MAX_REMEMBERED) {
    const oldest = memory.keys().next();
    if (!oldest.done) memory.delete(oldest.value);
  }
  memory.set(url, value);
}

/**
 * Ask for JSON a moment after the question stops changing, dropping any answer that arrives
 * for a question nobody is asking any more. An answer the server marks `no-store` is shown but
 * not remembered, so asking again can do better.
 */
export function useLookup<T>(
  memory: Map<string, T>,
  url: string | null,
  delay: number,
): Lookup<T> {
  const [answered, setAnswered] = useState<Answered<T> | null>(null);
  const [latest, setLatest] = useState<T | undefined>(undefined);

  useEffect(() => {
    if (!url || memory.has(url)) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const response = await fetch(url, { signal: controller.signal });
        if (!response.ok) throw new Error(`${response.status}`);
        const value = (await response.json()) as T;
        if (controller.signal.aborted) return;
        if (!response.headers.get("Cache-Control")?.includes("no-store")) {
          remember(memory, url, value);
        }
        setAnswered({ url, ok: true, value });
      } catch {
        if (!controller.signal.aborted) setAnswered({ url, ok: false });
      }
    }, delay);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [memory, url, delay]);

  const known = url !== null && memory.has(url);
  const settled = url !== null && answered?.url === url ? answered : null;
  const value = known ? memory.get(url) : settled?.ok ? settled.value : undefined;

  const showing = url === null ? undefined : value !== undefined ? value : latest;
  if (showing !== latest) setLatest(showing);

  return {
    value,
    latest: showing,
    pending: url !== null && !known && !settled,
    failed: !known && settled?.ok === false,
  };
}
