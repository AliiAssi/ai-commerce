import type { InferredName, SortOption } from "@/lib/api/types";
import { isDefaultSort, parseSort } from "@/lib/catalog-sort";

export type RawParams = Record<string, string | string[] | undefined>;

export const INFERRED_ORDER: readonly InferredName[] = [
  "category",
  "origin",
  "min_price",
  "max_price",
  "in_stock_only",
  "sort",
];

const INFERRED_NAMES = new Set<string>(INFERRED_ORDER);

export interface CatalogParams {
  q: string;
  category: string;
  origin: string;
  minPrice: string;
  maxPrice: string;
  inStockOnly: boolean;
  /** Only what the shopper chose; null leaves the search free to apply a sort it understood. */
  sort: SortOption | null;
  ignoreInferred: InferredName[];
  page: number;
}

export function one(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0] ?? "";
  return value ?? "";
}

/** §9.1: repeatable *and* comma-separated, with unknown names dropped rather than rejected. */
export function readIgnored(value: string | string[] | undefined | null): InferredName[] {
  const raw = Array.isArray(value) ? value : value ? [value] : [];
  const names = raw
    .flatMap((entry) => entry.split(","))
    .map((entry) => entry.trim())
    .filter((entry): entry is InferredName => INFERRED_NAMES.has(entry));
  return [...new Set(names)];
}

/**
 * §9.1's stale-bookmark rule applies to the price boxes too. The API answers a negative or
 * non-numeric bound with a 422, which reaches the page as a thrown ApiError and takes it down
 * — so an unusable bound is dropped here instead of being sent. An impossible *range* survives
 * this and is answered with an empty grid: see `isImpossibleRange`.
 */
function readPrice(value: string | string[] | undefined): string {
  const raw = one(value).trim();
  if (!raw) return "";
  const amount = Number(raw);
  return Number.isFinite(amount) && amount >= 0 ? raw : "";
}

function readSort(value: string, hasQuery: boolean): SortOption | null {
  const known = parseSort(value, hasQuery);
  if (known !== value || (!hasQuery && isDefaultSort(known, hasQuery))) return null;
  return known;
}

// Every filter lives in the URL, which is what makes the whole page cacheable and the rail's
// active state impossible to desync from the grid.
export function readParams(raw: RawParams): CatalogParams {
  const pageNumber = Number.parseInt(one(raw.page), 10);
  const q = one(raw.q).trim();
  return {
    q,
    category: one(raw.category).trim(),
    origin: one(raw.origin).trim(),
    minPrice: readPrice(raw.min_price),
    maxPrice: readPrice(raw.max_price),
    inStockOnly: one(raw.in_stock_only) === "true",
    sort: readSort(one(raw.sort), Boolean(q)),
    ignoreInferred: readIgnored(raw.ignore_inferred),
    page: Number.isFinite(pageNumber) && pageNumber > 0 ? pageNumber : 1,
  };
}

/**
 * Serialise the state every link has to carry.
 *
 * §5.3 requires `q`, explicit filters, inferred overrides and sort to survive pagination and
 * sorting. Anything omitted here is silently dropped from the shopper's search the moment they
 * turn a page — which is the bug this function exists to prevent. `page` is left out on
 * purpose, so any change to the search starts again at the first page.
 */
export function toQuery(params: CatalogParams): URLSearchParams {
  const entries: Array<[string, string]> = [
    ["q", params.q],
    ["category", params.category],
    ["origin", params.origin],
    ["min_price", params.minPrice],
    ["max_price", params.maxPrice],
    ["in_stock_only", params.inStockOnly ? "true" : ""],
    ["sort", params.sort ?? ""],
    ["ignore_inferred", params.q ? params.ignoreInferred.join(",") : ""],
  ];
  const query = new URLSearchParams();
  for (const [key, value] of entries) {
    if (value) query.set(key, value);
  }
  return query;
}

const EMPTY_PARAMS: CatalogParams = {
  q: "",
  category: "",
  origin: "",
  minPrice: "",
  maxPrice: "",
  inStockOnly: false,
  sort: null,
  ignoreInferred: [],
  page: 1,
};

export function catalogHref(params: Partial<CatalogParams> = {}): string {
  const query = toQuery({ ...EMPTY_PARAMS, ...params }).toString();
  return query ? `/catalog?${query}` : "/catalog";
}

export function clearsSearch(params: CatalogParams): CatalogParams {
  return {
    ...params,
    q: "",
    ignoreInferred: [],
    sort: params.sort === "relevance" ? null : params.sort,
  };
}

export function isImpossibleRange(params: CatalogParams): boolean {
  return (
    Boolean(params.minPrice) &&
    Boolean(params.maxPrice) &&
    Number(params.minPrice) > Number(params.maxPrice)
  );
}

export function explicitValue(params: CatalogParams, name: InferredName): string {
  switch (name) {
    case "category":
      return params.category;
    case "origin":
      return params.origin;
    case "min_price":
      return params.minPrice;
    case "max_price":
      return params.maxPrice;
    case "in_stock_only":
      return params.inStockOnly ? "true" : "";
    case "sort":
      return params.sort ?? "";
  }
}

export function countFilters(params: CatalogParams): number {
  return INFERRED_ORDER.filter((name) => name !== "sort" && explicitValue(params, name)).length;
}

function withoutExplicit(params: CatalogParams, name: InferredName): CatalogParams {
  switch (name) {
    case "category":
      return { ...params, category: "" };
    case "origin":
      return { ...params, origin: "" };
    case "min_price":
      return { ...params, minPrice: "" };
    case "max_price":
      return { ...params, maxPrice: "" };
    case "in_stock_only":
      return { ...params, inStockOnly: false };
    case "sort":
      return { ...params, sort: null };
  }
}

function ignoring(params: CatalogParams, name: InferredName, ignored: boolean): CatalogParams {
  const rest = params.ignoreInferred.filter((entry) => entry !== name);
  return { ...params, ignoreInferred: ignored ? [...rest, name] : rest };
}

export type Understood = Partial<Record<InferredName, string>>;

function sameValue(name: InferredName, a: string, b: string): boolean {
  if (name === "min_price" || name === "max_price") return Number(a) === Number(b);
  return a === b;
}

/**
 * Set one filter while a search is on. The value the words already asked for is left to the
 * words, and clearing something the words asked for has to say so — otherwise the search would
 * simply apply it again.
 */
export function choose(
  params: CatalogParams,
  understood: Understood,
  name: InferredName,
  value: string,
): CatalogParams {
  const bare = withoutExplicit(params, name);
  const read = understood[name];
  if (!value) return ignoring(bare, name, read !== undefined);
  if (read !== undefined && sameValue(name, read, value)) return ignoring(bare, name, false);

  const kept = ignoring(bare, name, false);
  switch (name) {
    case "category":
      return { ...kept, category: value };
    case "origin":
      return { ...kept, origin: value };
    case "min_price":
      return { ...kept, minPrice: value };
    case "max_price":
      return { ...kept, maxPrice: value };
    case "in_stock_only":
      return { ...kept, inStockOnly: value === "true" };
    case "sort":
      return { ...kept, sort: value as SortOption };
  }
}

/** The default order is an absence, so picking it means setting aside a sort the words asked for. */
export function chooseSort(
  params: CatalogParams,
  understood: Understood,
  sort: SortOption,
): CatalogParams {
  return choose(params, understood, "sort", isDefaultSort(sort, Boolean(params.q)) ? "" : sort);
}
