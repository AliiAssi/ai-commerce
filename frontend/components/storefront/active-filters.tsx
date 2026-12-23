import { CatalogLink } from "./catalog-nav";
import { ReadingChips } from "./search-reading";
import type { ReadingChip } from "@/lib/search-reading";

/** The filters on a shelf nobody searched; a search shows its own in the reading above it. */
export function ActiveFilters({
  chips,
  clearHref,
}: {
  chips: readonly ReadingChip[];
  clearHref: string;
}) {
  if (chips.length === 0) return null;

  return (
    <div
      className="mb-7 flex flex-wrap items-center gap-2 text-sm"
      data-testid="active-filters"
    >
      <span className="me-1 text-ink-muted">Showing</span>
      <ReadingChips chips={chips} lang="en" testId="active-chip" />
      {chips.length > 1 && (
        <CatalogLink href={clearHref} className="text-ink-muted underline hover:text-brand">
          Clear all
        </CatalogLink>
      )}
    </div>
  );
}
