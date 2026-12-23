import type {
  InferredName,
  Product,
  ProductPage,
  SearchMode,
  SearchUnderstanding,
  SearchWidening,
} from "@/lib/api/types";
import { matchesByMeaning } from "@/lib/search-copy";

const DESCRIPTION_LENGTH = 120;

export type PreviewItem = Pick<
  Product,
  "id" | "name" | "description" | "origin" | "price" | "image_url"
>;

/** What the header panel needs from a search, and nothing the shopper should not see. */
export interface SearchPreview {
  items: PreviewItem[];
  total: number;
  totalIsExact: boolean;
  mode: SearchMode;
  unmatched: string;
  understanding: SearchUnderstanding | null;
  widening: SearchWidening | null;
}

export const EMPTY_PREVIEW: SearchPreview = {
  items: [],
  total: 0,
  totalIsExact: true,
  mode: "filters_only",
  unmatched: "",
  understanding: null,
  widening: null,
};

export function toPreview({ items, total, search }: ProductPage): SearchPreview {
  const mode = search?.mode ?? "lexical";
  const widening = search?.widening ?? null;
  // A preview may compare words alone to stay quick. The search itself will find more than
  // that, so no number counted here can be promised.
  const wordsOnly = mode === "lexical";
  return {
    items: items.map(({ id, name, description, origin, price, image_url }) => ({
      id,
      name,
      description: description.slice(0, DESCRIPTION_LENGTH),
      origin,
      price,
      image_url,
    })),
    total,
    totalIsExact: !wordsOnly && (search?.total_is_exact ?? true),
    mode,
    unmatched: search?.unmatched ?? "",
    understanding: search?.understanding ?? null,
    widening: widening && wordsOnly ? { ...widening, extra: null } : widening,
  };
}

/** A full answer may be shared for a while; one that only compared words may not (§12). */
export function isShareable({ search }: ProductPage): boolean {
  return (
    !search?.degraded && (matchesByMeaning(search?.mode) || search?.mode === "filters_only")
  );
}

export function previewQuery(q: string, ignored: readonly InferredName[]): string {
  const query = new URLSearchParams({ q });
  if (ignored.length > 0) query.set("ignore_inferred", [...ignored].sort().join(","));
  return query.toString();
}
