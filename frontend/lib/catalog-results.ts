import "server-only";

import { interpretSearch, listProducts, type ProductSearch } from "@/lib/api/catalog";
import { ApiError } from "@/lib/api/client";
import type {
  Category,
  ProductPage,
  SearchMetadata,
  SearchUnderstanding,
  UnderstoodPart,
} from "@/lib/api/types";
import { type CatalogParams, isImpossibleRange } from "@/lib/catalog-params";
import { type CopyLang, copyLang, guessLang } from "@/lib/search-copy";
import { partsOf, type ReadingChip, readingChips } from "@/lib/search-reading";

const PAGE_SIZE = 12;

export interface CatalogResults {
  page: ProductPage;
  search: SearchMetadata | undefined;
  understanding: SearchUnderstanding | null;
  parts: UnderstoodPart[];
  chips: ReadingChip[];
  lang: CopyLang;
}

function ask(params: CatalogParams): ProductSearch {
  return {
    q: params.q || undefined,
    category: params.category || undefined,
    origin: params.origin || undefined,
    min_price: params.minPrice || undefined,
    max_price: params.maxPrice || undefined,
    in_stock_only: params.inStockOnly || undefined,
    sort: params.sort ?? undefined,
    page: params.page,
    ignore_inferred: params.ignoreInferred,
  };
}

/**
 * A combination the API refuses is a contradiction the shopper can see and undo — an empty
 * grid under their own chips, never a 500. The impossible range is caught here so the request
 * is not even made; the 422 arm covers whatever else the API decides is unusable.
 */
async function loadProducts(params: CatalogParams): Promise<ProductPage> {
  const nothing: ProductPage = {
    items: [],
    total: 0,
    page: params.page,
    page_size: PAGE_SIZE,
    pages: 0,
  };
  if (isImpossibleRange(params)) return nothing;
  try {
    return await listProducts(ask(params));
  } catch (error) {
    if (error instanceof ApiError && error.isInvalidRequest) return nothing;
    throw error;
  }
}

/** A refused search never says how it was read, and that reading is the way out of it. */
async function readRefused(params: CatalogParams): Promise<SearchUnderstanding | null> {
  try {
    return await interpretSearch(ask(params));
  } catch {
    return null;
  }
}

export async function loadCatalog(
  params: CatalogParams,
  categories: Promise<Category[]>,
): Promise<CatalogResults> {
  const [page, shelves] = await Promise.all([loadProducts(params), categories]);
  const search = page.search;
  const understanding = params.q
    ? (search?.understanding ?? (search ? null : await readRefused(params)))
    : null;
  const parts = understanding?.parts ?? partsOf(search);
  const language = understanding?.language ?? search?.language;
  const lang = params.q ? (language ? copyLang(language) : guessLang(params.q)) : "en";

  return {
    page,
    search,
    understanding,
    parts,
    chips: readingChips(params, parts, shelves, lang),
    lang,
  };
}
