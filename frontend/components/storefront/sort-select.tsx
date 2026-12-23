"use client";

import { useRouter } from "next/navigation";

import { useCatalogNav } from "./catalog-nav";
import type { SortOption } from "@/lib/api/types";
import { sortsFor } from "@/lib/catalog-sort";

export function SortSelect({
  value,
  hrefs,
  hasQuery = false,
  waiting = false,
}: {
  value: SortOption;
  /** Where each choice leads. The page builds them: only it knows what the words asked for. */
  hrefs: Record<string, string>;
  /** §5.3: relevance is offered, and is the default, only while a query is active */
  hasQuery?: boolean;
  /** The search may still set the order itself, and will replace this control when it does. */
  waiting?: boolean;
}) {
  const router = useRouter();
  const nav = useCatalogNav();

  return (
    <label className="flex shrink-0 items-center gap-2 text-sm text-ink-muted">
      <span aria-hidden="true">Sort</span>
      <select
        name="sort"
        aria-label="Sort products"
        value={value}
        disabled={waiting}
        onChange={(event) => {
          const href = hrefs[event.target.value];
          // Through the provider so the change is a tracked transition and the grid goes
          // stale; a bare push gives no pending state to read at all.
          if (nav) nav.navigate(href);
          else router.push(href);
        }}
        className="h-11 cursor-pointer border-0 border-b border-border bg-transparent text-sm text-ink focus:outline-none disabled:cursor-not-allowed disabled:opacity-40 md:h-8"
      >
        {sortsFor(hasQuery).map((option) => (
          <option key={option.value} value={option.value}>
            {option.text}
          </option>
        ))}
      </select>
    </label>
  );
}
