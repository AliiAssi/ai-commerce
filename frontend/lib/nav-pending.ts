export function isPendingHref(pendingHref: string | null, linkHref: string): boolean {
  return pendingHref !== null && pendingHref === linkHref;
}

/**
 * The shelf to light while a page loads. A search may be about to understand a shelf from its
 * words, which the address cannot say, so the current one stays lit until the answer lands.
 */
export function optimisticCategory(pendingHref: string | null, current: string): string {
  if (pendingHref === null) return current;
  const mark = pendingHref.indexOf("?");
  const query = new URLSearchParams(mark === -1 ? "" : pendingHref.slice(mark + 1));
  return query.get("category") ?? (query.get("q") ? current : "");
}
