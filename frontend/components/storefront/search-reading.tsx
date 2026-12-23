import { ChipFace, chipClass } from "@/components/search/chip";
import { SearchMark } from "@/components/search/search-mark";
import { CatalogLink } from "@/components/storefront/catalog-nav";
import { catalogHref } from "@/lib/catalog-params";
import { copyDir, copyFor, type CopyLang } from "@/lib/search-copy";
import type { ReadingChip } from "@/lib/search-reading";

/** Each condition as a link to the same search without it, or with it again. */
export function ReadingChips({
  chips,
  lang,
  testId,
}: {
  chips: readonly ReadingChip[];
  lang: CopyLang;
  testId: string;
}) {
  const copy = copyFor(lang);
  return chips.map((chip) => (
    <CatalogLink
      key={chip.name}
      href={catalogHref(chip.next)}
      className={chipClass(chip.on)}
      aria-label={chip.on ? copy.dropPart(chip.label) : copy.restorePart(chip.label)}
      data-testid={`${testId}-${chip.name}`}
      data-on={chip.on}
    >
      <ChipFace label={chip.label} on={chip.on} />
    </CatalogLink>
  ));
}

export function SearchReading({
  label,
  chips,
  aside,
  lang,
  busy = false,
  clearHref,
}: {
  label: string;
  chips: readonly ReadingChip[];
  aside: string;
  lang: CopyLang;
  busy?: boolean;
  clearHref: string;
}) {
  return (
    <div
      dir={copyDir(lang)}
      lang={lang}
      className="flex min-w-0 flex-wrap items-center gap-2 text-sm rtl:text-field"
      data-testid="search-reading"
    >
      <span className="me-1 inline-flex items-center gap-2.5 text-ink">
        <SearchMark busy={busy} />
        {label}
      </span>
      <ReadingChips chips={chips} lang={lang} testId="chip" />
      {aside && <span className="text-ink-muted">{aside}</span>}
      <CatalogLink
        href={clearHref}
        className="ms-1 inline-flex min-h-11 items-center text-ink-muted underline decoration-border underline-offset-4 hover:text-brand hover:decoration-brand md:min-h-8"
        data-testid="clear-search"
      >
        {copyFor(lang).clearSearch}
      </CatalogLink>
    </div>
  );
}

export function SearchNote({
  children,
  lang,
  testId,
}: {
  children: string;
  lang: CopyLang;
  testId: string;
}) {
  return (
    <p
      dir={copyDir(lang)}
      lang={lang}
      role="status"
      className="mb-7 border-s-2 border-border ps-3 text-sm text-ink-muted rtl:text-field"
      data-testid={testId}
    >
      {children}
    </p>
  );
}
