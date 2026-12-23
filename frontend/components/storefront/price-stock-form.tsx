"use client";

import { useRouter } from "next/navigation";
import type { FormEvent } from "react";

import { CatalogLink, useCatalogNav } from "./catalog-nav";
import { Button } from "@/components/ui/button";
import { Eyebrow } from "@/components/ui/typography";
import {
  type CatalogParams,
  catalogHref,
  choose,
  toQuery,
  type Understood,
} from "@/lib/catalog-params";

const BOX =
  "w-full min-w-0 rounded-el border border-border bg-surface px-2.5 py-2 text-sm text-ink placeholder:text-ink-faint focus:border-brand focus:outline-none disabled:cursor-not-allowed disabled:opacity-40";

const OWN_FIELDS = new Set(["min_price", "max_price", "in_stock_only"]);

/**
 * Still a plain GET form, so it works before the page is interactive. What the script adds is
 * telling "I emptied the box the search filled in" apart from "I never touched it".
 */
export function PriceStockForm({
  params,
  understood,
  minPrice,
  maxPrice,
  inStockOnly,
  waiting = false,
}: {
  params: CatalogParams;
  understood: Understood;
  minPrice: string;
  maxPrice: string;
  inStockOnly: boolean;
  /** The search may still fill these in, and what is typed before then would be replaced. */
  waiting?: boolean;
}) {
  const nav = useCatalogNav();
  const router = useRouter();
  const carried = [...toQuery(params)].filter(([name]) => !OWN_FIELDS.has(name));

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const value = (name: string) => String(form.get(name) ?? "").trim();

    let next = choose(params, understood, "min_price", value("min_price"));
    next = choose(next, understood, "max_price", value("max_price"));
    next = choose(next, understood, "in_stock_only", value("in_stock_only"));

    const href = catalogHref(next);
    if (nav) nav.navigate(href);
    else router.push(href);
  }

  return (
    <form
      key={`${minPrice}|${maxPrice}|${inStockOnly}`}
      action="/catalog"
      method="get"
      className="flex flex-col gap-5"
      onSubmit={onSubmit}
    >
      {carried.map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}

      <fieldset disabled={waiting} className="contents">
        <div className="flex flex-col gap-2.5">
          <Eyebrow>Price</Eyebrow>
          <div className="flex items-center gap-2">
            <input
              type="number"
              name="min_price"
              min="0"
              step="0.01"
              placeholder="Min"
              aria-label="Minimum price"
              defaultValue={minPrice}
              className={BOX}
            />
            <span aria-hidden="true" className="text-ink-faint">
              –
            </span>
            <input
              type="number"
              name="max_price"
              min="0"
              step="0.01"
              placeholder="Max"
              aria-label="Maximum price"
              defaultValue={maxPrice}
              className={BOX}
            />
          </div>
        </div>

        <label className="flex items-center gap-2 text-sm text-ink-muted">
          <input
            type="checkbox"
            name="in_stock_only"
            value="true"
            defaultChecked={inStockOnly}
            className="rounded border-border text-brand focus:ring-brand disabled:opacity-40"
          />
          In stock only
        </label>

        <div className="flex items-center gap-4">
          <Button type="submit" size="sm">
            Apply
          </Button>
          <CatalogLink href="/catalog" className="text-sm text-ink-muted hover:text-brand">
            Clear
          </CatalogLink>
        </div>
      </fieldset>
    </form>
  );
}
