import type { Metadata } from "next";
import { Suspense } from "react";

import { QuickAdd } from "@/components/cart/add-to-bag";
import { MarkedText } from "@/components/search/marked-text";
import { ActiveFilters } from "@/components/storefront/active-filters";
import {
  CatalogHeading,
  CatalogLink,
  CategoryLink,
  StaleResults,
} from "@/components/storefront/catalog-nav";
import { PriceStockForm } from "@/components/storefront/price-stock-form";
import { SearchNote, SearchReading } from "@/components/storefront/search-reading";
import { SortSelect } from "@/components/storefront/sort-select";
import { Pagination } from "@/components/ui/pagination";
import { Plate } from "@/components/ui/plate";
import {
  FilterRailSkeleton,
  PLATE_GRID,
  PLATE_GRID_SIZES,
  PlateGridSkeleton,
  Skeleton,
} from "@/components/ui/skeleton";
import { Eyebrow } from "@/components/ui/typography";
import { listCategories } from "@/lib/api/catalog";
import type { Category, InferredName } from "@/lib/api/types";
import {
  type CatalogParams,
  catalogHref,
  choose,
  chooseSort,
  clearsSearch,
  countFilters,
  one,
  type RawParams,
  readParams,
  toQuery,
} from "@/lib/catalog-params";
import { type CatalogResults, loadCatalog } from "@/lib/catalog-results";
import { defaultSort, sortsFor } from "@/lib/catalog-sort";
import {
  copyDir,
  copyFor,
  goodsLabel,
  guessLang,
  isFaultDegradation,
  readingAside,
  readingLabel,
  wideningLabel,
} from "@/lib/search-copy";
import { effectiveValue, fitsOf, marksFor, understoodValues } from "@/lib/search-reading";
import { categoryDescription, NO_INDEX, pageMetadata } from "@/lib/seo";
import { aiEnabled } from "@/lib/store";

export const revalidate = 300;

/**
 * A category is the page worth ranking, so it keeps its query in the canonical; sort, paging
 * and filters collapse onto it, and a search result is never indexed at all.
 */
export async function generateMetadata(props: {
  searchParams: Promise<RawParams>;
}): Promise<Metadata> {
  const raw = await props.searchParams;
  const slug = one(raw.category).trim();
  let category: Category | undefined;
  if (slug) {
    try {
      category = (await listCategories()).find((c) => c.slug === slug);
    } catch {
      category = undefined;
    }
  }
  const metadata = category
    ? pageMetadata({
        title: category.name,
        description: categoryDescription(category),
        path: `/catalog?category=${category.slug}`,
      })
    : pageMetadata({
        title: "Catalog",
        description:
          "Browse every shelf of Lebanese goods: olive oil and za'atar, the mouneh pantry, coffee and sweets, ceramics, soap, textiles, cedar woodwork, glass and copper.",
        path: "/catalog",
      });
  const q = one(raw.q).trim();
  return q ? { ...metadata, title: q, robots: NO_INDEX } : metadata;
}

export default async function CatalogPage(props: { searchParams: Promise<RawParams> }) {
  const params = readParams(await props.searchParams);
  const categories = listCategories();
  const results = loadCatalog(params, categories);

  return (
    <>
      <Suspense fallback={<HeadingWhileReading params={params} />}>
        <Heading params={params} results={results} />
      </Suspense>

      <div className="grid gap-8 lg:grid-cols-[13rem_1fr] lg:items-start lg:gap-12">
        {/* CSS can hide content but cannot reveal a closed <details>, so the desktop rail is a
            second always-open copy of the same panel rather than a media query on this one. */}
        <details
          className="border-b border-border pb-5 lg:hidden"
          data-testid="filters-disclosure"
        >
          <summary className="cursor-pointer list-none text-sm font-medium text-ink marker:hidden [&::-webkit-details-marker]:hidden">
            <span className="inline-flex items-center gap-1.5">
              Filters
              <FilterCount count={countFilters(params)} />
              <span aria-hidden="true" className="text-ink-faint">
                &darr;
              </span>
            </span>
          </summary>
          <div className="mt-6 flex flex-col gap-8">
            <Filters params={params} categories={categories} results={results} />
          </div>
        </details>

        <aside
          className="hidden flex-col gap-8 lg:sticky lg:top-24 lg:flex"
          data-testid="filters-rail"
        >
          <Filters params={params} categories={categories} results={results} />
        </aside>

        <div className="min-w-0">
          {params.q ? (
            <Suspense fallback={<SearchToolbarWhileReading params={params} />}>
              <SearchToolbar params={params} results={results} />
            </Suspense>
          ) : (
            <ShelfToolbar params={params} results={results} />
          )}

          <StaleResults>
            <Suspense fallback={<PlateGridSkeleton />}>
              <Results params={params} results={results} />
            </Suspense>
          </StaleResults>
        </div>
      </div>
    </>
  );
}

const HEADING = "mb-9 flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2";
const TITLE =
  "min-w-0 font-serif text-3xl leading-snug tracking-snug text-balance wrap-anywhere md:text-4xl";

async function Heading({
  params,
  results,
}: {
  params: CatalogParams;
  results: Promise<CatalogResults>;
}) {
  const { page, understanding, parts, lang } = await results;
  const count = <Eyebrow tone="muted">{goodsLabel(page.total, lang)}</Eyebrow>;

  if (!params.q) {
    return (
      <div className={HEADING}>
        <h1 className={TITLE}>Catalog</h1>
        {count}
      </div>
    );
  }
  return (
    <div className={HEADING} dir={copyDir(lang)} lang={lang}>
      <h1 className={TITLE} data-testid="search-title">
        {understanding ? (
          <MarkedText marks={marksFor(understanding.segments, parts)} />
        ) : (
          params.q
        )}
      </h1>
      {count}
    </div>
  );
}

function HeadingWhileReading({ params }: { params: CatalogParams }) {
  const lang = guessLang(params.q);
  return (
    <div className={HEADING} dir={copyDir(lang)} lang={lang}>
      <h1 className={TITLE}>{params.q || "Catalog"}</h1>
      <Skeleton className="h-3 w-20" />
    </div>
  );
}

function FilterCount({ count }: { count: number }) {
  if (count === 0) return null;
  return <span className="rounded-full bg-brand px-1.5 text-xs text-surface">{count}</span>;
}

function Filters({
  params,
  categories,
  results,
}: {
  params: CatalogParams;
  categories: Promise<Category[]>;
  results: Promise<CatalogResults>;
}) {
  const chosenShelf = <CategoryRail params={params} categories={categories} />;
  const chosenPrices = (
    <PriceStockForm
      params={params}
      understood={{}}
      minPrice={params.minPrice}
      maxPrice={params.maxPrice}
      inStockOnly={params.inStockOnly}
      waiting={Boolean(params.q)}
    />
  );
  if (!params.q) {
    return (
      <>
        <Suspense fallback={<FilterRailSkeleton />}>{chosenShelf}</Suspense>
        {chosenPrices}
      </>
    );
  }
  // The search may understand a shelf or a price of its own; until it says so, the rail shows
  // what the shopper picked.
  return (
    <>
      <Suspense fallback={<FilterRailSkeleton />}>
        <Suspense fallback={chosenShelf}>
          <CategoryRail params={params} categories={categories} results={results} />
        </Suspense>
      </Suspense>
      <Suspense fallback={chosenPrices}>
        <UnderstoodPrices params={params} results={results} />
      </Suspense>
    </>
  );
}

async function CategoryRail({
  params,
  categories,
  results,
}: {
  params: CatalogParams;
  categories: Promise<Category[]>;
  results?: Promise<CatalogResults>;
}) {
  const list = await categories;
  const parts = results ? (await results).parts : [];
  const totalGoods = list.reduce((sum, c) => sum + c.product_count, 0);
  const current = effectiveValue(params, parts, "category");

  // A category link changes the category, drops the search term, and resets to page 1.
  const browsing = clearsSearch(params);
  const categoryHref = (slug: string) => catalogHref({ ...browsing, category: slug });

  return (
    <div className="flex flex-col gap-2.5">
      <Eyebrow>Category</Eyebrow>
      <div className="flex flex-col">
        <CategoryLink
          href={categoryHref("")}
          slug=""
          name="Everything"
          count={totalGoods}
          current={current}
        />
        {list.map((category) => (
          <CategoryLink
            key={category.id}
            href={categoryHref(category.slug)}
            slug={category.slug}
            name={category.name}
            count={category.product_count}
            current={current}
          />
        ))}
      </div>
    </div>
  );
}

async function UnderstoodPrices({
  params,
  results,
}: {
  params: CatalogParams;
  results: Promise<CatalogResults>;
}) {
  const { parts } = await results;
  return (
    <PriceStockForm
      params={params}
      understood={understoodValues(parts)}
      minPrice={effectiveValue(params, parts, "min_price")}
      maxPrice={effectiveValue(params, parts, "max_price")}
      inStockOnly={effectiveValue(params, parts, "in_stock_only") === "true"}
    />
  );
}

const TOOLBAR =
  "mb-7 flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-b border-border pb-4";

function sortHrefs(params: CatalogParams, results?: CatalogResults): Record<string, string> {
  const understood = understoodValues(results?.parts ?? []);
  return Object.fromEntries(
    sortsFor(Boolean(params.q)).map(({ value }) => [
      value,
      catalogHref(chooseSort(params, understood, value)),
    ]),
  );
}

/** Nothing here waits for the goods, so the sort is usable from the first moment. */
function ShelfToolbar({
  params,
  results,
}: {
  params: CatalogParams;
  results: Promise<CatalogResults>;
}) {
  return (
    <>
      <div className={TOOLBAR}>
        <Eyebrow tone="muted">
          <CatalogHeading category={params.category} />
        </Eyebrow>
        <SortSelect value={params.sort ?? defaultSort(false)} hrefs={sortHrefs(params)} />
      </div>
      <Suspense fallback={null}>
        <ChosenFilters params={params} results={results} />
      </Suspense>
    </>
  );
}

async function ChosenFilters({
  params,
  results,
}: {
  params: CatalogParams;
  results: Promise<CatalogResults>;
}) {
  const { chips } = await results;
  return <ActiveFilters chips={chips} clearHref={catalogHref({ sort: params.sort })} />;
}

async function SearchToolbar({
  params,
  results,
}: {
  params: CatalogParams;
  results: Promise<CatalogResults>;
}) {
  const settled = await results;
  const { page, search, understanding, parts, chips, lang } = settled;

  return (
    <div className={TOOLBAR}>
      <SearchReading
        label={readingLabel(
          {
            query: params.q,
            understood: parts.some((part) => part.state === "on"),
            total: page.total,
            mode: search?.mode,
          },
          lang,
        )}
        chips={chips}
        aside={readingAside(
          {
            query: params.q,
            leftover: understanding?.leftover ?? "",
            unmatched: "",
            total: search?.unmatched ? 0 : page.total,
            mode: search?.mode,
            hasParts: chips.length > 0,
          },
          lang,
        )}
        lang={lang}
        clearHref={catalogHref(clearsSearch(params))}
      />
      <SortSelect
        value={search?.effective_sort ?? params.sort ?? defaultSort(true)}
        hrefs={sortHrefs(params, settled)}
        hasQuery
      />
    </div>
  );
}

function SearchToolbarWhileReading({ params }: { params: CatalogParams }) {
  const lang = guessLang(params.q);
  return (
    <div className={TOOLBAR}>
      <SearchReading
        label={copyFor(lang).searching}
        chips={[]}
        aside=""
        lang={lang}
        busy
        clearHref={catalogHref(clearsSearch(params))}
      />
      <SortSelect
        value={params.sort ?? defaultSort(true)}
        hrefs={sortHrefs(params)}
        hasQuery
        waiting
      />
    </div>
  );
}

async function Results({
  params,
  results,
}: {
  params: CatalogParams;
  results: Promise<CatalogResults>;
}) {
  const settled = await results;
  const { page, search, chips, lang } = settled;
  const copy = copyFor(lang);
  if (page.items.length === 0) return <NothingFits params={params} results={settled} />;

  const fits = params.q ? fitsOf(chips) : undefined;
  return (
    <>
      {isFaultDegradation(search) && (
        <SearchNote lang={lang} testId="degraded-notice">
          {copy.degradedNotice}
        </SearchNote>
      )}
      {search?.unmatched && (
        <SearchNote lang={lang} testId="unmatched-note">
          {copy.unmatchedNote(search.unmatched)}
        </SearchNote>
      )}
      <div className={PLATE_GRID}>
        {page.items.map((product) => (
          <Plate
            key={product.id}
            product={product}
            quickAdd={<QuickAdd productId={product.id} productName={product.name} />}
            fits={fits}
            sizes={PLATE_GRID_SIZES}
          />
        ))}
      </div>
      <Widen params={params} results={settled} className="mt-7" />
      <Pagination page={page.page} pages={page.pages} query={toQuery(params)} />
    </>
  );
}

const TEXT_LINK =
  "inline-block border-b border-brand/40 py-0.5 text-sm text-brand transition-colors hover:border-brand rtl:text-field";

/** The one condition that is keeping the most out, as a link to the search without it. */
function Widen({
  params,
  results,
  className,
}: {
  params: CatalogParams;
  results: CatalogResults;
  className?: string;
}) {
  const { page, search, parts, chips, lang } = results;
  const widening = search?.widening;
  if (!widening) return null;

  const name: InferredName = widening.name;
  const label = wideningLabel(widening, {
    total: page.total,
    label: chips.find((chip) => chip.name === name)?.label ?? "",
    lang,
  });
  if (!label) return null;

  return (
    <p className={className}>
      <CatalogLink
        href={catalogHref(choose(params, understoodValues(parts), name, ""))}
        dir={copyDir(lang)}
        lang={lang}
        className={TEXT_LINK}
        data-testid="widen"
      >
        {label}
      </CatalogLink>
    </p>
  );
}

function NothingFits({ params, results }: { params: CatalogParams; results: CatalogResults }) {
  const { search, chips, lang } = results;
  const copy = copyFor(lang);
  const narrowed = chips.some((chip) => chip.on);
  const title = isFaultDegradation(search)
    ? copy.degradedEmpty
    : !params.q
      ? copy.tooFiltered
      : narrowed
        ? copy.tooNarrow
        : { title: copy.nothingMatches.title(params.q), body: copy.nothingMatches.body };

  return (
    <div dir={copyDir(lang)} lang={lang} className="py-4" data-testid="nothing-fits">
      <p className="font-serif text-2xl leading-snug wrap-anywhere">{title.title}</p>
      <p className="mt-2 text-ink-muted">{title.body}</p>
      <div className="mt-6 flex flex-wrap items-center gap-x-7 gap-y-3">
        <Widen params={params} results={results} />
        {params.q && !narrowed && (
          <CatalogLink href={catalogHref({ q: copy.tryInstead })} className={TEXT_LINK}>
            {copy.tryInstead}
          </CatalogLink>
        )}
        {params.q && aiEnabled && (
          <button type="button" className={TEXT_LINK} data-chat-open data-chat-draft={params.q}>
            {copy.askAssistant}
          </button>
        )}
        <CatalogLink href="/catalog" className={TEXT_LINK}>
          {copy.browseEverything}
        </CatalogLink>
      </div>
    </div>
  );
}
