import type {
  Category,
  InferredName,
  PartState,
  SearchMetadata,
  SearchSegment,
  UnderstoodPart,
} from "@/lib/api/types";
import {
  type CatalogParams,
  choose,
  explicitValue,
  INFERRED_ORDER,
  type Understood,
} from "@/lib/catalog-params";
import { type CopyLang, partLabel } from "@/lib/search-copy";

/** One run of the shopper's own words. `on` is underlined; `replaced` is struck through. */
export interface Mark {
  text: string;
  state: PartState | null;
}

export function marksFor(
  segments: readonly SearchSegment[],
  parts: readonly Pick<UnderstoodPart, "name" | "state">[],
): Mark[] {
  const states = new Map(parts.map((part) => [part.name, part.state]));
  return segments.map(({ text, names }) => {
    const found = names.map((name) => states.get(name)).filter((state) => state !== undefined);
    if (found.includes("on")) return { text, state: "on" };
    return { text, state: found.includes("replaced") ? "replaced" : null };
  });
}

/** The parts the search reported, or the bare filters from an API that predates them. */
export function partsOf(search: SearchMetadata | undefined): UnderstoodPart[] {
  if (search?.understanding) return search.understanding.parts;
  return Object.entries(search?.inferred_filters ?? {}).map(([name, value]) => ({
    name: name as InferredName,
    value,
    label: value,
    label_ar: value,
    state: "on",
  }));
}

export function understoodValues(parts: readonly UnderstoodPart[]): Understood {
  return Object.fromEntries(parts.map((part) => [part.name, part.value]));
}

export interface ReadingChip {
  name: InferredName;
  label: string;
  on: boolean;
  /** The search with this one part flipped and everything else intact. */
  next: CatalogParams;
}

/**
 * Every condition on the results, whether the words asked for it or the shopper picked it, in
 * one fixed order so that flipping one never reshuffles the rest.
 */
export function readingChips(
  params: CatalogParams,
  parts: readonly UnderstoodPart[],
  categories: readonly Category[],
  lang: CopyLang,
): ReadingChip[] {
  const understood = understoodValues(parts);
  const chips: ReadingChip[] = [];

  for (const name of INFERRED_ORDER) {
    const part = parts.find((entry) => entry.name === name);
    const picked = explicitValue(params, name);
    if (name !== "sort" && picked && part?.state !== "on") {
      const label = pickedLabel(name, picked, categories);
      chips.push({
        name,
        label: partLabel({ name, value: picked, label, label_ar: label }, lang),
        on: true,
        next: choose(params, understood, name, ""),
      });
    } else if (part && part.state !== "replaced") {
      const on = part.state === "on";
      chips.push({
        name,
        label: partLabel(part, lang),
        on,
        next: choose(params, understood, name, on ? "" : part.value),
      });
    }
  }
  return chips;
}

function pickedLabel(
  name: InferredName,
  value: string,
  categories: readonly Category[],
): string {
  if (name !== "category") return value;
  return categories.find((entry) => entry.slug === value)?.name ?? value.replaceAll("-", " ");
}

/** What the rail should show as chosen: the shopper's pick, else what the words asked for. */
export function effectiveValue(
  params: CatalogParams,
  parts: readonly UnderstoodPart[],
  name: InferredName,
): string {
  const picked = explicitValue(params, name);
  if (picked) return picked;
  return parts.find((part) => part.name === name && part.state === "on")?.value ?? "";
}

/** Which facts on a product answered the search, so they can carry the same underline. */
export function fitsOf(chips: readonly Pick<ReadingChip, "name" | "on">[]): {
  origin: boolean;
  price: boolean;
} {
  const on = new Set(chips.filter((chip) => chip.on).map((chip) => chip.name));
  return { origin: on.has("origin"), price: on.has("min_price") || on.has("max_price") };
}
