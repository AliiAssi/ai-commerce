"use client";

import Link from "next/link";
import type { Ref } from "react";

import { ChipFace, chipClass } from "./chip";
import { MarkedText } from "./marked-text";
import { SearchMark } from "./search-mark";
import { Button } from "@/components/ui/button";
import { Price } from "@/components/ui/price";
import { ProductImage } from "@/components/ui/product-image";
import { Skeleton } from "@/components/ui/skeleton";
import type { InferredName, SearchUnderstanding } from "@/lib/api/types";
import type { Lookup } from "@/lib/client/use-lookup";
import { cn } from "@/lib/cn";
import {
  announcement,
  copyDir,
  copyFor,
  type CopyLang,
  copyLang,
  EXAMPLES_INTRO,
  partLabel,
  readingAside,
  readingLabel,
  SEARCH_EXAMPLES,
  seeAllLabel,
  wideningLabel,
} from "@/lib/search-copy";
import type { PreviewItem, SearchPreview } from "@/lib/search-preview";
import { fitsOf } from "@/lib/search-reading";

const WAITING_ROWS = ["w-2/5", "w-3/5", "w-1/3"];

const OPTION = "transition-colors duration-fast aria-selected:bg-brand-subtle/75";

const TEXT_LINK =
  "border-b border-brand/40 py-0.5 text-sm text-brand transition-colors hover:border-brand rtl:text-field";

export function optionId(id: string, index: number): string {
  return `${id}-option-${index}`;
}

interface PanelProps {
  ref: Ref<HTMLDivElement>;
  id: string;
  asked: string;
  lang: string;
  reading: SearchUnderstanding | null;
  readingPending: boolean;
  preview: Lookup<SearchPreview>;
  active: number;
  assistant: boolean;
  onActive: (index: number) => void;
  onExample: (query: string) => void;
  onFlip: (name: InferredName, value: string, on: boolean) => void;
  onLeave: () => void;
}

export function SearchPanel({ ref, asked, ...rest }: PanelProps) {
  return (
    <div
      ref={ref}
      // Pressing anything in here keeps the cursor in the field, and the phone keyboard up.
      onMouseDown={(event) => event.preventDefault()}
      className="search-panel absolute inset-x-0 top-full z-50 h-(--panel-room) overflow-y-auto overscroll-contain border-t border-border bg-surface md:mt-2 md:h-auto md:max-h-[calc(var(--panel-room)-1rem)] md:rounded-card md:border md:shadow-pop"
      data-testid="search-panel"
    >
      {asked ? <Answer asked={asked} {...rest} /> : <Examples {...rest} />}
    </div>
  );
}

function Examples({
  id,
  active,
  onActive,
  onExample,
}: Pick<PanelProps, "id" | "active" | "onActive" | "onExample">) {
  return (
    <>
      <p className="px-4 pt-4 pb-2 text-sm text-ink-muted">{EXAMPLES_INTRO}</p>
      <div id={`${id}-options`} role="listbox" aria-label="Example searches" className="pb-2">
        {SEARCH_EXAMPLES.map((example, index) => (
          <button
            key={example.query}
            id={optionId(id, index)}
            type="button"
            role="option"
            aria-selected={active === index}
            tabIndex={-1}
            onClick={() => onExample(example.query)}
            onMouseMove={() => onActive(index)}
            className={cn(
              "flex w-full flex-wrap items-baseline justify-between gap-x-4 px-4 py-2.5 text-start",
              OPTION,
            )}
          >
            <span
              lang={example.lang}
              dir={copyDir(example.lang)}
              className="font-serif text-lg md:text-xl"
            >
              <MarkedText marks={example.marks} />
            </span>
            <span className="text-label text-ink-muted">{example.note}</span>
          </button>
        ))}
      </div>
    </>
  );
}

function Answer({
  id,
  asked,
  lang: language,
  reading,
  readingPending,
  preview,
  active,
  assistant,
  onActive,
  onExample,
  onFlip,
  onLeave,
}: Omit<PanelProps, "ref">) {
  const lang = copyLang(language);
  const dir = copyDir(lang);
  const copy = copyFor(lang);
  const shown = preview.latest;
  const settled = preview.value;
  const parts = (reading ?? shown?.understanding)?.parts ?? [];
  const on = parts.filter((part) => part.state === "on");
  const labels = on.map((part) => partLabel(part, lang));
  // Words alone finding nothing says nothing about what the store has.
  const unknown = preview.failed || (settled?.total === 0 && settled.mode === "lexical");
  const nothing = !unknown && settled?.total === 0;
  const waiting = preview.pending && !shown?.items.length;

  const label =
    unknown && on.length === 0
      ? copy.noPreview
      : readingLabel(
          {
            query: asked,
            understood: on.length > 0,
            total: settled?.total ?? null,
            mode: settled?.mode,
          },
          lang,
        );
  const aside = unknown
    ? copy.noPreviewHint
    : settled
      ? readingAside(
          {
            query: asked,
            leftover: settled.understanding?.leftover ?? "",
            unmatched: settled.unmatched,
            total: settled.total,
            mode: settled.mode,
            hasParts: parts.length > 0,
          },
          lang,
        )
      : "";

  return (
    <>
      <div dir={dir} lang={lang} className="flex flex-wrap items-center gap-2 px-4 pt-3.5 pb-3">
        <span className="me-1 inline-flex items-center gap-2.5 text-sm text-ink rtl:text-field">
          <SearchMark busy={preview.pending || readingPending} />
          {label}
        </span>
        {parts.map((part) => {
          const isOn = part.state === "on";
          return (
            <button
              key={part.name}
              type="button"
              aria-pressed={isOn}
              className={chipClass(isOn)}
              onClick={() => onFlip(part.name, part.value, !isOn)}
              data-testid={`panel-chip-${part.name}`}
            >
              <ChipFace label={partLabel(part, lang)} on={isOn} />
            </button>
          );
        })}
        {aside && <span className="text-sm text-ink-muted rtl:text-field">{aside}</span>}
      </div>

      {/* Always here, so the field never points at a list that does not exist. */}
      <div
        id={`${id}-options`}
        role="listbox"
        aria-label="Matching products"
        aria-busy={preview.pending || undefined}
        className={cn(
          "transition-opacity duration-fast",
          !nothing && !unknown && "border-t border-border py-1.5",
          preview.pending && !waiting && "opacity-40",
        )}
      >
        {waiting
          ? WAITING_ROWS.map((width) => <WaitingRow key={width} width={width} />)
          : !unknown &&
            shown?.items.map((item, index) => (
              <PreviewRow
                key={item.id}
                id={optionId(id, index)}
                item={item}
                fits={fitsOf(on.map(({ name }) => ({ name, on: true })))}
                active={active === index}
                onActive={() => onActive(index)}
                onLeave={onLeave}
              />
            ))}
      </div>

      {nothing && (
        <div dir={dir} lang={lang} className="border-t border-border px-4 pt-3.5 pb-4.5">
          <p className="font-serif text-xl">
            {on.length > 0 ? copy.tooNarrow.title : copy.nothingMatches.title(asked)}
          </p>
          <p className="mt-1.5 text-sm text-ink-muted rtl:text-field">
            {on.length > 0 ? copy.tooNarrow.body : copy.nothingMatches.body}
          </p>
          {on.length === 0 && (
            <button
              type="button"
              className={cn(TEXT_LINK, "mt-3.5")}
              onClick={() => onExample(copy.tryInstead)}
            >
              {copy.tryInstead}
            </button>
          )}
        </div>
      )}

      {!waiting && (
        <Footer
          asked={asked}
          lang={lang}
          preview={preview}
          nothing={nothing}
          unknown={unknown}
          assistant={assistant}
          labelFor={(name) => {
            const part = parts.find((entry) => entry.name === name);
            return part ? partLabel(part, lang) : "";
          }}
          onWiden={(name) => {
            const part = parts.find((entry) => entry.name === name);
            if (part) onFlip(name, part.value, false);
          }}
          onLeave={onLeave}
        />
      )}

      <p role="status" className="sr-only" lang={lang}>
        {(settled || unknown) &&
          announcement(
            {
              labels,
              total: unknown ? null : (settled?.total ?? null),
              exact: settled?.totalIsExact ?? false,
              query: asked,
            },
            lang,
          )}
      </p>
    </>
  );
}

function Footer({
  asked,
  lang,
  preview,
  nothing,
  unknown,
  assistant,
  labelFor,
  onWiden,
  onLeave,
}: {
  asked: string;
  lang: CopyLang;
  preview: Lookup<SearchPreview>;
  nothing: boolean;
  unknown: boolean;
  assistant: boolean;
  labelFor: (name: InferredName) => string;
  onWiden: (name: InferredName) => void;
  onLeave: () => void;
}) {
  const shown = preview.latest;
  const widening = unknown ? null : preview.value?.widening;
  const wider =
    widening &&
    wideningLabel(widening, {
      total: preview.value?.total ?? 0,
      label: labelFor(widening.name),
      lang,
    });
  const showAssistant = nothing && assistant;
  if (nothing && !wider && !showAssistant) return null;

  return (
    <div
      dir={copyDir(lang)}
      lang={lang}
      className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5 border-t border-border px-4 py-3"
    >
      {!nothing && (
        <Button
          type="submit"
          className="min-h-12 w-full md:min-h-9 md:w-auto rtl:text-field rtl:tracking-normal"
        >
          {unknown
            ? copyFor(lang).searchCatalog
            : seeAllLabel(shown?.total ?? 0, shown?.totalIsExact ?? false, lang)}
        </Button>
      )}
      {wider && widening && (
        <button type="button" className={TEXT_LINK} onClick={() => onWiden(widening.name)}>
          {wider}
        </button>
      )}
      {showAssistant && (
        <button
          type="button"
          className={TEXT_LINK}
          data-chat-open
          data-chat-draft={asked}
          onClick={onLeave}
        >
          {copyFor(lang).askAssistant}
        </button>
      )}
    </div>
  );
}

const ROW = "grid grid-cols-[3.25rem_minmax(0,1fr)_auto] items-start gap-3.5 px-4 py-2.5";

function PreviewRow({
  id,
  item,
  fits,
  active,
  onActive,
  onLeave,
}: {
  id: string;
  item: PreviewItem;
  fits: { origin: boolean; price: boolean };
  active: boolean;
  onActive: () => void;
  onLeave: () => void;
}) {
  return (
    <Link
      id={id}
      href={`/products/${item.id}`}
      role="option"
      aria-selected={active}
      tabIndex={-1}
      prefetch={false}
      onClick={onLeave}
      onMouseMove={onActive}
      className={cn(ROW, OPTION)}
    >
      <span className="relative block aspect-[4/5] overflow-hidden rounded-el bg-surface-sunk">
        <ProductImage src={item.image_url} alt="" sizes="3.25rem" />
      </span>
      <span className="min-w-0">
        <span className="block truncate font-serif text-lg leading-snug">{item.name}</span>
        <span className="block truncate text-sm text-ink-muted">{item.description}</span>
        {item.origin && (
          <span className="block text-sm text-ink-muted">
            <span className={cn(fits.origin && "marked")}>{item.origin}</span>
          </span>
        )}
      </span>
      <span className={cn("leading-snug", fits.price && "marked")}>
        <Price value={item.price} size="lg" />
      </span>
    </Link>
  );
}

function WaitingRow({ width }: { width: string }) {
  return (
    <div className={ROW} aria-hidden="true">
      <Skeleton className="aspect-[4/5] w-full" />
      <span className="pt-1">
        <Skeleton className={cn("h-4", width)} />
        <Skeleton className="mt-3 h-3 w-5/6" />
      </span>
      <Skeleton className="mt-1 h-4 w-11" />
    </div>
  );
}
