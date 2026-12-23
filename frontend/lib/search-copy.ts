import type {
  InferredName,
  SearchMetadata,
  SearchMode,
  SearchWidening,
  UnderstoodPart,
} from "@/lib/api/types";
import type { Mark } from "@/lib/search-reading";

/**
 * Bilingual copy for search-specific UI only.
 *
 * §4 keeps broader storefront localization out of scope: the header, the cart and the checkout
 * stay English. What must be bilingual is the interpretation the shopper is shown and the
 * feedback when a search goes wrong — so a shopper who types Arabic reads the explanation in
 * Arabic. The language is the detected query language, the only signal the shopper gave.
 *
 * Nothing here names a provider, a model or an error code (§12), and nothing claims a match by
 * meaning when the search only compared words (§5.3).
 */
export type CopyLang = "en" | "ar";

export function copyLang(language: string | undefined): CopyLang {
  return language === "ar" ? "ar" : "en";
}

/** Text direction for a copy block. Search results themselves stay in the page direction. */
export function copyDir(lang: CopyLang): "rtl" | "ltr" {
  return lang === "ar" ? "rtl" : "ltr";
}

const ARABIC = /[\u0600-\u06FF]/;

/** Before the parser has answered, the script being typed is the best guess at its language. */
export function guessLang(text: string): CopyLang {
  return ARABIC.test(text) && !/[a-z]/i.test(text) ? "ar" : "en";
}

const arabicNumber = new Intl.NumberFormat("ar-u-nu-arab", { useGrouping: false });
const arabicPlural = new Intl.PluralRules("ar");

function amount(value: string, lang: CopyLang): string {
  const number = Number(value);
  if (!Number.isFinite(number)) return value;
  if (lang === "en") return Number.isInteger(number) ? String(number) : number.toFixed(2);
  return arabicNumber.format(number);
}

function goods(count: number, lang: CopyLang): string {
  if (lang === "en") return count === 1 ? "1 good" : `${count} goods`;
  switch (arabicPlural.select(count)) {
    case "one":
      return "منتج واحد";
    case "two":
      return "منتجان";
    case "many":
      return `${arabicNumber.format(count)} منتجاً`;
    case "other":
      return `${arabicNumber.format(count)} منتج`;
    default:
      return `${arabicNumber.format(count)} منتجات`;
  }
}

const SORTED: Record<CopyLang, Record<string, string>> = {
  en: {
    price_asc: "Lowest price first",
    price_desc: "Highest price first",
    rating: "Best rated first",
    newest: "Newest first",
    relevance: "Best match first",
  },
  ar: {
    price_asc: "الأرخص أولاً",
    price_desc: "الأغلى أولاً",
    rating: "الأعلى تقييماً أولاً",
    newest: "الأحدث أولاً",
    relevance: "الأنسب أولاً",
  },
};

type Labelled = Pick<UnderstoodPart, "name" | "value" | "label" | "label_ar">;

const PART: Record<CopyLang, Record<InferredName, (part: Labelled) => string>> = {
  en: {
    category: (part) => part.label,
    origin: (part) => `From ${part.label}`,
    min_price: (part) => `Over $${amount(part.value, "en")}`,
    max_price: (part) => `Under $${amount(part.value, "en")}`,
    in_stock_only: () => "In stock",
    sort: (part) => SORTED.en[part.value] ?? part.value,
  },
  ar: {
    category: (part) => part.label_ar,
    origin: (part) => `من ${part.label_ar}`,
    min_price: (part) => `فوق ${amount(part.value, "ar")}$`,
    max_price: (part) => `تحت ${amount(part.value, "ar")}$`,
    in_stock_only: () => "متوفر",
    sort: (part) => SORTED.ar[part.value] ?? part.value,
  },
};

export function partLabel(part: Labelled, lang: CopyLang): string {
  return PART[lang][part.name](part);
}

interface Copy {
  understood: string;
  searching: string;
  noMatch: string;
  byMeaning: string;
  closest: string;
  leftoverByMeaning: (words: string) => string;
  leftoverByKeyword: (words: string) => string;
  leftoverUnmatched: (words: string) => string;
  narrowHint: string;
  unmatchedNote: (words: string) => string;
  dropPart: (label: string) => string;
  restorePart: (label: string) => string;
  clearSearch: string;
  searchCatalog: string;
  noPreview: string;
  noPreviewHint: string;
  degradedNotice: string;
  nothingMatches: { title: (query: string) => string; body: string };
  tooNarrow: { title: string; body: string };
  tooFiltered: { title: string; body: string };
  degradedEmpty: { title: string; body: string };
  tryInstead: string;
  askAssistant: string;
  browseEverything: string;
}

const COPY: Record<CopyLang, Copy> = {
  en: {
    understood: "Understood",
    searching: "Searching",
    noMatch: "No match",
    byMeaning: "Matched by meaning",
    closest: "Closest matches",
    leftoverByMeaning: (words) => `“${words}” by meaning`,
    leftoverByKeyword: (words) => `“${words}” by keyword`,
    leftoverUnmatched: (words) => `nothing matched “${words}”`,
    narrowHint: "Add a place or a price to narrow it.",
    unmatchedNote: (words) =>
      `Nothing in the store matches “${words}”. These are all the goods that fit the rest.`,
    dropPart: (label) => `Remove filter: ${label}`,
    restorePart: (label) => `Use again: ${label}`,
    clearSearch: "Clear search",
    searchCatalog: "Search the catalog",
    noPreview: "No preview",
    noPreviewHint: "Search the catalog to see what fits.",
    degradedNotice:
      "Showing basic keyword matches because the smarter search is currently unavailable.",
    nothingMatches: {
      title: (query) => `Nothing in the store fits “${query}”.`,
      body: "Say what it is for, or who would use it.",
    },
    tooNarrow: {
      title: "Nothing in the store fits all of that.",
      body: "Take away one of the things we understood to widen it.",
    },
    tooFiltered: {
      title: "Nothing in the store fits all of that.",
      body: "Take away one of the filters, or widen the price range.",
    },
    degradedEmpty: {
      title: "No keyword matches for that search",
      body: "The smarter search is briefly unavailable, so only exact words were matched. Try again shortly, or use simpler words.",
    },
    tryInstead: "gift for someone who loves coffee",
    askAssistant: "Ask the assistant instead",
    browseEverything: "Browse everything",
  },
  ar: {
    understood: "فهمنا",
    searching: "نبحث",
    noMatch: "لا نتائج",
    byMeaning: "مطابقة بالمعنى",
    closest: "أقرب النتائج",
    leftoverByMeaning: (words) => `«${words}» بالمعنى`,
    leftoverByKeyword: (words) => `«${words}» بالكلمات`,
    leftoverUnmatched: (words) => `لا شيء يطابق «${words}»`,
    narrowHint: "أضف مكاناً أو سعراً لتضييق البحث.",
    unmatchedNote: (words) =>
      `لا شيء في المتجر يطابق «${words}». هذه كل المنتجات التي تناسب بقية بحثك.`,
    dropPart: (label) => `إزالة الفلتر: ${label}`,
    restorePart: (label) => `استخدامه مجدداً: ${label}`,
    clearSearch: "امسح البحث",
    searchCatalog: "ابحث في المتجر",
    noPreview: "لا معاينة",
    noPreviewHint: "ابحث في المتجر لترى ما يناسبك.",
    degradedNotice: "نعرض تطابق الكلمات فقط لأن البحث الذكي غير متاح مؤقتاً.",
    nothingMatches: {
      title: (query) => `لا شيء في المتجر يناسب «${query}».`,
      body: "قل لنا لأي غرض تريده، أو من سيستعمله.",
    },
    tooNarrow: {
      title: "لا شيء في المتجر يجمع كل هذا.",
      body: "أزل واحداً مما فهمناه لتوسيع البحث.",
    },
    tooFiltered: {
      title: "لا شيء في المتجر يجمع كل هذا.",
      body: "أزل أحد الفلاتر، أو وسّع نطاق السعر.",
    },
    degradedEmpty: {
      title: "لا تطابق للكلمات في هذا البحث",
      body: "البحث الذكي غير متاح مؤقتاً، لذلك تمت مطابقة الكلمات الحرفية فقط. حاول بعد قليل، أو استخدم كلمات أبسط.",
    },
    tryInstead: "هدية لمن يحب القهوة",
    askAssistant: "اسأل المساعد بدلاً من ذلك",
    browseEverything: "تصفّح كل المنتجات",
  },
};

export function copyFor(lang: CopyLang): Copy {
  return COPY[lang];
}

export { goods as goodsLabel };

export function seeAllLabel(total: number, exact: boolean, lang: CopyLang): string {
  if (lang === "ar") {
    return exact ? `عرض كل النتائج (${arabicNumber.format(total)})` : "عرض كل النتائج";
  }
  if (!exact) return "See all in the catalog";
  if (total === 1) return "See it in the catalog";
  if (total === 2) return "See both in the catalog";
  return `See all ${total} in the catalog`;
}

const WIDER: Record<
  CopyLang,
  Record<string, { counted: (many: boolean, label: string) => string; open: string }>
> = {
  en: {
    origin: {
      counted: (many) => `if ${many ? "they" : "it"} can come from anywhere`,
      open: "Try it from anywhere",
    },
    category: { counted: (_, label) => `outside ${label}`, open: "Try the other shelves" },
    min_price: { counted: () => "at any price", open: "Try it at any price" },
    max_price: { counted: () => "at any price", open: "Try it at any price" },
    in_stock_only: { counted: () => "if sold out is fine", open: "Include what is sold out" },
  },
  ar: {
    origin: { counted: () => "من أي مكان", open: "جرّب من أي مكان" },
    category: { counted: (_, label) => `خارج ${label}`, open: "جرّب الأقسام الأخرى" },
    min_price: { counted: () => "بأي سعر", open: "جرّب بأي سعر" },
    max_price: { counted: () => "بأي سعر", open: "جرّب بأي سعر" },
    in_stock_only: { counted: () => "غير متوفرة الآن", open: "أضف غير المتوفر" },
  },
};

/** What taking one condition away would add. Counted only when the number is known to hold. */
export function wideningLabel(
  widening: SearchWidening,
  { total, label, lang }: { total: number; label: string; lang: CopyLang },
): string | null {
  const copy = WIDER[lang][widening.name];
  if (!copy) return null;
  const extra = widening.extra;
  if (extra === null) return copy.open;

  const rest = copy.counted(extra > 1, label);
  if (total === 0) return `${goods(extra, lang)} ${rest}`;
  if (lang === "en") return `${extra} more ${rest}`;
  if (extra === 1) return `منتج آخر ${rest}`;
  if (extra === 2) return `منتجان آخران ${rest}`;
  return `${goods(extra, lang)} أخرى ${rest}`;
}

export function matchesByMeaning(mode: SearchMode | undefined): boolean {
  return mode === "hybrid" || mode === "hybrid_reranked";
}

/** How the search was answered, in the words shown beside the mark. */
export function readingLabel(
  {
    query,
    understood,
    total,
    mode,
  }: { query: string; understood: boolean; total: number | null; mode?: SearchMode },
  lang: CopyLang,
): string {
  const copy = COPY[lang];
  if (understood) return copy.understood;
  if (total === null) return copy.searching;
  if (total === 0) return copy.noMatch;
  return matchesByMeaning(mode) && wordCount(query) > 2 ? copy.byMeaning : copy.closest;
}

/** What became of the words that were not a shelf, a place or a price. */
export function readingAside(
  {
    query,
    leftover,
    unmatched,
    total,
    mode,
    hasParts,
  }: {
    query: string;
    leftover: string;
    unmatched: string;
    total: number;
    mode?: SearchMode;
    hasParts: boolean;
  },
  lang: CopyLang,
): string {
  const copy = COPY[lang];
  if (unmatched) return copy.leftoverUnmatched(unmatched);
  if (total === 0) return "";
  if (hasParts) {
    if (!leftover) return "";
    return matchesByMeaning(mode)
      ? copy.leftoverByMeaning(leftover)
      : copy.leftoverByKeyword(leftover);
  }
  return matchesByMeaning(mode) && wordCount(query) > 2 ? copy.narrowHint : "";
}

function wordCount(query: string): number {
  return query.trim().split(/\s+/).filter(Boolean).length;
}

/**
 * Whether a degraded result is worth telling the shopper about.
 *
 * `degraded` is also true when smart search is merely switched off, which is a configuration
 * choice, and when only the final ordering step was skipped, which still matched by meaning.
 * The notice says words were all that was compared, so it is kept for when that is so.
 */
export function isFaultDegradation(search: SearchMetadata | undefined): boolean {
  return (
    Boolean(search?.degraded) &&
    search?.mode === "lexical" &&
    search.degraded_reason !== "feature_disabled"
  );
}

export const FIELD_LABEL = "Describe what you are looking for, in English or Arabic";
export const FIELD_PROMPT = "What are you looking for?";
export const EXAMPLES_INTRO = "Describe what you want, in English or Arabic.";

export interface SearchExample {
  query: string;
  marks: Mark[];
  note: string;
  lang: CopyLang;
}

function example(marked: string, note: string): SearchExample {
  const marks = marked
    .split(/(\[[^\]]+\])/)
    .filter(Boolean)
    .map((piece) =>
      piece.startsWith("[")
        ? { text: piece.slice(1, -1), state: "on" as const }
        : { text: piece, state: null },
    );
  const query = marks.map((mark) => mark.text).join("");
  return { query, marks, note, lang: guessLang(query) };
}

export const SEARCH_EXAMPLES: readonly SearchExample[] = [
  example("[soap] from [Tripoli] [under $15]", "a place and a price"),
  example("something sweet for guests", "by meaning"),
  example("[blown glass] from [the south]", "a whole region"),
  example("[زجاج] من [الجنوب] [تحت ٥٠]", "in Arabic"),
];

/** The quotation marks an example sits in while the field is resting. */
export const HINT: Record<CopyLang, { before: string; after: string }> = {
  en: { before: "Try “", after: "”" },
  ar: { before: "جرّب «", after: "»" },
};

export function announcement(
  {
    labels,
    total,
    exact,
    query,
  }: { labels: string[]; total: number | null; exact: boolean; query: string },
  lang: CopyLang,
): string {
  const copy = COPY[lang];
  const read = labels.length > 0 ? `${copy.understood}: ${labels.join(", ")}. ` : "";
  if (total === null) return `${read}${copy.noPreviewHint}`;
  if (total === 0) {
    return `${read}${labels.length > 0 ? copy.tooNarrow.title : copy.nothingMatches.title(query)}`;
  }
  return `${read}${exact ? goods(total, lang) : copy.closest}.`;
}
