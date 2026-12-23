"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useId, useRef, useState } from "react";
import type { FocusEvent, FormEvent, KeyboardEvent, SyntheticEvent } from "react";
import { createPortal } from "react-dom";

import { MarkedText } from "./marked-text";
import { SearchMark } from "./search-mark";
import { optionId, SearchPanel } from "./search-panel";
import { useCatalogNav } from "@/components/storefront/catalog-nav";
import { Icon } from "@/components/ui/icon";
import type { InferredName, SearchUnderstanding } from "@/lib/api/types";
import { catalogHref, readIgnored } from "@/lib/catalog-params";
import { createMemory, useLookup } from "@/lib/client/use-lookup";
import { cn } from "@/lib/cn";
import { FIELD_LABEL, FIELD_PROMPT, guessLang, HINT, SEARCH_EXAMPLES } from "@/lib/search-copy";
import { carryMarks } from "@/lib/search-marks";
import { previewQuery, type SearchPreview } from "@/lib/search-preview";
import { marksFor } from "@/lib/search-reading";

const READ_AFTER_MS = 80;
const SUGGEST_AFTER_MS = 350;

const readings = createMemory<SearchUnderstanding | null>();
const previews = createMemory<SearchPreview>();

/** A part switched off by the shopper, and the value it had — unknown when it came by URL. */
type SwitchedOff = Partial<Record<InferredName, string | null>>;

function without(off: SwitchedOff, name: InferredName): SwitchedOff {
  const rest = { ...off };
  delete rest[name];
  return rest;
}

interface HeaderSearchProps {
  className?: string;
  assistant: boolean;
}

const FIELD = "search-field flex h-11 items-center rounded-el border border-border ps-3";
const FIELD_ICON = "h-4.5 w-4.5 shrink-0 text-ink-muted";

/**
 * Keyed by the address, so the field always says what the page under it is showing and never
 * keeps a term the shopper abandoned.
 *
 * Only the catalog has a query to read. Reading the URL anywhere else would turn the box on a
 * prerendered page into something the browser swaps out, under a shopper already typing in it.
 * On the catalog that swap is unavoidable, so what stands in for the box takes no typing.
 */
export function HeaderSearch(props: HeaderSearchProps) {
  const pathname = usePathname();
  if (pathname !== "/catalog") return <SearchBox key={pathname} {...props} />;
  return (
    <Suspense fallback={<EmptyField className={props.className} />}>
      <CatalogSearch {...props} />
    </Suspense>
  );
}

function EmptyField({ className }: { className?: string }) {
  return (
    <div className={className} aria-hidden="true">
      <div className={FIELD}>
        <Icon name="search" className={FIELD_ICON} />
      </div>
    </div>
  );
}

function CatalogSearch(props: HeaderSearchProps) {
  const params = useSearchParams();
  return (
    <SearchBox
      key={params.toString()}
      {...props}
      query={params.get("q") ?? ""}
      ignored={readIgnored(params.getAll("ignore_inferred"))}
    />
  );
}

export function SearchBox({
  query = "",
  ignored = [],
  assistant,
  className,
}: {
  query?: string;
  ignored?: readonly InferredName[];
  assistant: boolean;
  className?: string;
}) {
  const router = useRouter();
  const nav = useCatalogNav();
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const panel = useRef<HTMLDivElement>(null);

  const [text, setText] = useState(query);
  const [off, setOff] = useState<SwitchedOff>(() =>
    Object.fromEntries(ignored.map((name) => [name, null])),
  );
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [typing, setTyping] = useState(false);
  const [scrolled, setScrolled] = useState(0);
  const [resting, setResting] = useState(0);

  const asked = text.trim();
  const switchedOff = Object.keys(off) as InferredName[];
  const ask = asked ? previewQuery(asked, switchedOff) : null;
  const reading = useLookup(
    readings,
    ask && `/api/search/interpretation?${ask}`,
    typing ? READ_AFTER_MS : 0,
  );
  const preview = useLookup(
    previews,
    open && ask ? `/api/search/suggestions?${ask}` : null,
    typing ? SUGGEST_AFTER_MS : 0,
  );

  // "From Tripoli" switched off must not silence "from Beirut" typed in its place.
  const outdated = reading.value?.parts.find(
    (part) => part.state === "off" && off[part.name] !== part.value,
  );
  if (outdated) {
    const rest = without(off, outdated.name);
    setOff(off[outdated.name] === null ? { ...rest, [outdated.name]: outdated.value } : rest);
  }

  useFitToView(panel, open);

  const read = asked ? (reading.latest ?? null) : null;
  const marks = marksFor(carryMarks(read?.segments ?? [], text), read?.parts ?? []);
  const lang = read && !reading.pending ? read.language : guessLang(text);
  const options = asked ? (preview.latest?.items.length ?? 0) : SEARCH_EXAMPLES.length;
  const hint = SEARCH_EXAMPLES[resting % SEARCH_EXAMPLES.length];

  function type(next: string) {
    setText(next);
    setTyping(true);
    setActive(-1);
    setOpen(true);
    if (!next.trim()) setOff({});
  }

  function tryExample(next: string) {
    setText(next);
    setTyping(false);
    setActive(-1);
    setOff({});
    input.current?.focus();
  }

  function flip(name: InferredName, value: string, on: boolean) {
    setOff(on ? without(off, name) : { ...off, [name]: value });
    setTyping(false);
    setActive(-1);
  }

  function close() {
    if (!open) return;
    setOpen(false);
    setActive(-1);
    if (!asked) setResting(resting + 1);
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    const q = input.current?.value.trim() ?? "";
    const href = catalogHref({ q, ignoreInferred: switchedOff });
    input.current?.blur();
    close();
    if (nav) nav.navigate(href);
    else router.push(href);
  }

  function onKeyDown(event: KeyboardEvent) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      if (open) {
        close();
        input.current?.focus();
      } else if (text) {
        setText("");
        setOff({});
      }
      return;
    }
    if (event.target !== input.current) return;

    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!open) {
        setOpen(true);
        return;
      }
      const stops = options + 1;
      const step = event.key === "ArrowDown" ? 1 : -1;
      setActive(((active + 1 + step + stops) % stops) - 1);
    } else if (event.key === "Enter" && open && active >= 0) {
      event.preventDefault();
      document.getElementById(optionId(id, active))?.click();
    }
  }

  function onFocus(event: FocusEvent<HTMLInputElement>) {
    if (!event.currentTarget.form?.contains(event.relatedTarget)) setOpen(true);
  }

  function onBlur(event: FocusEvent<HTMLFormElement>) {
    if (!event.currentTarget.contains(event.relatedTarget)) close();
  }

  const follow = (event: SyntheticEvent<HTMLInputElement>) =>
    setScrolled(event.currentTarget.scrollLeft);

  return (
    <form
      action="/catalog"
      method="get"
      role="search"
      className={cn("md:relative", className)}
      onSubmit={onSubmit}
      onKeyDown={onKeyDown}
      onBlur={onBlur}
      data-testid="search-box"
    >
      <div
        className={cn(FIELD, "transition-colors duration-fast hover:border-ink-faint")}
        onClick={() => input.current?.focus()}
      >
        <Icon name="search" className={FIELD_ICON} />
        <div className="relative ms-2.5 h-full min-w-0 flex-1 text-base md:text-field">
          <label className="sr-only" htmlFor={`${id}-q`}>
            {FIELD_LABEL}
          </label>
          <input
            ref={input}
            id={`${id}-q`}
            type="search"
            name="q"
            data-testid="header-search"
            dir="auto"
            maxLength={200}
            placeholder=" "
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            enterKeyHint="search"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={open}
            aria-controls={open ? `${id}-options` : undefined}
            aria-activedescendant={active >= 0 ? optionId(id, active) : undefined}
            value={text}
            onChange={(event) => type(event.target.value)}
            onFocus={onFocus}
            onClick={() => setOpen(true)}
            onScroll={follow}
            onSelect={follow}
            className="peer absolute inset-0 w-full bg-transparent outline-none [&::-webkit-search-cancel-button]:[-webkit-appearance:none]"
          />
          {/* The same words in the same place, invisible but for the underlines they carry. */}
          <div
            aria-hidden="true"
            dir="auto"
            className="search-ghost pointer-events-none absolute inset-0 overflow-hidden whitespace-pre text-transparent peer-placeholder-shown:hidden"
          >
            <div style={{ transform: `translateX(${-scrolled}px)` }}>
              <MarkedText marks={marks} />
            </div>
          </div>
          {!text && (
            <div
              aria-hidden="true"
              dir={!open && hint.lang === "ar" ? "rtl" : "ltr"}
              className="search-ghost pointer-events-none absolute inset-0 hidden overflow-hidden whitespace-pre text-ink-muted peer-placeholder-shown:block"
            >
              {open ? (
                FIELD_PROMPT
              ) : (
                <>
                  {HINT[hint.lang].before}
                  <MarkedText marks={hint.marks} />
                  {HINT[hint.lang].after}
                </>
              )}
            </div>
          )}
        </div>
        {text ? (
          <button
            type="button"
            aria-label="Clear the search"
            className="grid h-full w-11 shrink-0 place-items-center text-ink-muted transition-colors hover:text-brand"
            onMouseDown={keepFocus}
            onClick={() => type("")}
          >
            <Icon name="close" />
          </button>
        ) : (
          <SearchMark className="mx-3" />
        )}
      </div>

      {open && (
        <SearchPanel
          ref={panel}
          id={id}
          asked={asked}
          lang={lang}
          reading={read}
          readingPending={reading.pending}
          preview={preview}
          active={active}
          assistant={assistant}
          onActive={setActive}
          onExample={tryExample}
          onFlip={flip}
          onLeave={close}
        />
      )}
      {open &&
        createPortal(
          <div
            className="scrim fixed inset-0 z-30 bg-surface-sunk/60"
            // Held until the press is over, or a tap would land on whatever is underneath.
            onMouseDown={keepFocus}
            onClick={() => {
              input.current?.blur();
              close();
            }}
          />,
          document.body,
        )}
    </form>
  );
}

function keepFocus(event: SyntheticEvent) {
  event.preventDefault();
}

/**
 * Give the panel the height that is really left under the field. On a phone that changes when
 * the keyboard opens, which no CSS length reports.
 */
function useFitToView(panel: React.RefObject<HTMLDivElement | null>, open: boolean) {
  useEffect(() => {
    if (!open) return;
    const view = window.visualViewport;
    const fit = () => {
      const element = panel.current;
      if (!element) return;
      const bottom = view ? view.offsetTop + view.height : window.innerHeight;
      const room = Math.max(bottom - element.getBoundingClientRect().top, 0);
      element.style.setProperty("--panel-room", `${room}px`);
    };
    fit();
    view?.addEventListener("resize", fit);
    view?.addEventListener("scroll", fit);
    window.addEventListener("scroll", fit, { passive: true });
    window.addEventListener("resize", fit);
    return () => {
      view?.removeEventListener("resize", fit);
      view?.removeEventListener("scroll", fit);
      window.removeEventListener("scroll", fit);
      window.removeEventListener("resize", fit);
    };
  }, [panel, open]);
}
