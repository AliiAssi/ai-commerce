from __future__ import annotations

import re
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from decimal import Decimal, InvalidOperation

from app.application.dtos.search_dto import (
    INFERRED_NAMES,
    EffectiveFilters,
    ExplicitFilters,
    InferredName,
    IntentSpan,
    QuerySegment,
    SearchIntent,
    SortKey,
)
from app.application.search.normalizer import (
    fold_for_matching,
    normalize,
    raw_offsets,
    tokenize,
)
from app.core.exceptions import AppError
from app.core.search_aliases import NUMBER_PATTERN, Alias, AliasLibrary

_TRAILING_NUMBER = re.compile(rf"\s*{NUMBER_PATTERN}")

_UNITS_EN = {
    "zero": 0,
    "one": 1,
    "two": 2,
    "three": 3,
    "four": 4,
    "five": 5,
    "six": 6,
    "seven": 7,
    "eight": 8,
    "nine": 9,
    "ten": 10,
    "eleven": 11,
    "twelve": 12,
    "thirteen": 13,
    "fourteen": 14,
    "fifteen": 15,
    "sixteen": 16,
    "seventeen": 17,
    "eighteen": 18,
    "nineteen": 19,
}
_TENS_EN = {
    "twenty": 20,
    "thirty": 30,
    "forty": 40,
    "fifty": 50,
    "sixty": 60,
    "seventy": 70,
    "eighty": 80,
    "ninety": 90,
}
_UNITS_AR = {
    "صفر": 0,
    "واحد": 1,
    "اثنان": 2,
    "اثنين": 2,
    "ثلاثة": 3,
    "ثلاث": 3,
    "اربعة": 4,
    "اربع": 4,
    "خمسة": 5,
    "خمس": 5,
    "ستة": 6,
    "ست": 6,
    "سبعة": 7,
    "سبع": 7,
    "ثمانية": 8,
    "ثماني": 8,
    "تسعة": 9,
    "تسع": 9,
    "عشرة": 10,
    "عشر": 10,
}
_TENS_AR = {
    "عشرين": 20,
    "ثلاثين": 30,
    "اربعين": 40,
    "خمسين": 50,
    "ستين": 60,
    "سبعين": 70,
    "ثمانين": 80,
    "تسعين": 90,
}
_HUNDRED = {"hundred": 100, "مئة": 100, "مائة": 100}

_NUMBER_WORDS = {
    fold_for_matching(word): value
    for word, value in {**_UNITS_EN, **_TENS_EN, **_UNITS_AR, **_TENS_AR, **_HUNDRED}.items()
}
_AR_TEN = fold_for_matching("عشر")
_WORD_NUMBER = re.compile(
    r"\s*(?:\$\s*)?((?:" + "|".join(sorted(_NUMBER_WORDS, key=len, reverse=True)) + r")"
    r"(?:[\s\-و]+(?:" + "|".join(sorted(_NUMBER_WORDS, key=len, reverse=True)) + r"))?)"
)


def _words_to_decimal(phrase: str) -> Decimal | None:
    parts = [p for p in re.split(r"[\s\-]+|(?<=\S)و(?=\S)", phrase) if p in _NUMBER_WORDS]
    if not parts:
        return None
    values = [_NUMBER_WORDS[p] for p in parts]
    if len(values) == 1:
        return Decimal(values[0])
    if len(values) == 2:
        first, second = values
        if first == 100:
            return Decimal(100 + second)
        if second == 100:
            return Decimal(first * 100)
        if parts[1] == _AR_TEN and 1 <= first <= 9:
            return Decimal(10 + first)
        if first >= 20 and second < 10:
            return Decimal(first + second)
        if second >= 20 and first < 10:
            return Decimal(second + first)
    return None


PARSER_VERSION = "2"

MAX_QUERY_LENGTH = 200

_CURRENCY_WINDOW = 12

_STOPWORDS = frozenset(
    fold_for_matching(word)
    for word in (
        "a", "an", "the", "for", "of", "and", "or", "with", "in", "on", "to", "from", "at",
        "some", "something", "any", "me", "my", "i", "is", "are", "that", "this", "please",
        "من", "في", "على", "الى", "او", "و", "مع", "عن", "شي", "شيء", "لل", "ال",
    )
)  # fmt: skip


class SearchValidationError(AppError):
    status_code = 422
    code = "invalid_search"


@dataclass(frozen=True, slots=True)
class _Span:
    start: int
    end: int
    names: tuple[InferredName, ...] = ()


@dataclass(frozen=True, slots=True)
class _AliasMatch:
    length: int
    span: _Span


def _overlaps(span: _Span | IntentSpan, taken: Sequence[_Span | IntentSpan]) -> bool:
    return any(span.start < other.end and other.start < span.end for other in taken)


def _is_stopword(word: str) -> bool:
    folded = fold_for_matching(word.casefold())
    return folded in _STOPWORDS or not tokenize(folded)


def _describes(text: str) -> bool:
    return any(not _is_stopword(word) for word in text.split())


def _without(text: str, cuts: Iterable[_Span | IntentSpan]) -> str:
    """`text` minus `cuts`, along with the prepositions left dangling in front of each one."""
    kept: list[str] = []
    cursor = 0
    for cut in sorted(cuts, key=lambda span: span.start):
        words = text[cursor : max(cursor, cut.start)].split()
        while words and _is_stopword(words[-1]):
            words.pop()
        kept.extend(words)
        cursor = max(cursor, cut.end)
    kept.extend(text[cursor:].split())
    return " ".join(kept)


def _decimal(raw: str) -> Decimal | None:
    try:
        value = Decimal(raw)
    except InvalidOperation:
        return None
    return value if value >= 0 else None


class IntentParser:
    def __init__(self, aliases: AliasLibrary) -> None:
        self._aliases = aliases

    def parse(self, raw: str) -> SearchIntent:
        raw = raw[:MAX_QUERY_LENGTH]
        query = normalize(raw)
        folded = fold_for_matching(query.normalized)

        taken: list[_Span] = []

        min_price, max_price = self._parse_prices(folded, taken)
        in_stock = self._parse_availability(folded, taken)
        sort = self._parse_sort(folded, taken)

        semantic_text = self._strip(query.normalized, taken)
        category_slug, category_span = self._parse_category(folded, semantic_text, query.language)
        origin_key, origin_span = self._parse_origin(folded, semantic_text)
        for span in (origin_span, category_span):
            if span is not None and not _overlaps(span, taken):
                taken.append(span)

        understood = tuple(
            IntentSpan(names=span.names, start=span.start, end=span.end)
            for span in sorted(taken, key=lambda span: span.start)
        )
        segments = _segments(raw, query.normalized, understood)

        return SearchIntent(
            original_query=query.original,
            normalized_query=query.normalized,
            language=query.language,
            semantic_text=semantic_text,
            understood=understood,
            segments=segments,
            leftover=_leftover(segments),
            inferred_category_slug=category_slug,
            inferred_origin=origin_key,
            inferred_min_price=min_price,
            inferred_max_price=max_price,
            inferred_in_stock_only=True if in_stock else None,
            inferred_sort=sort,
            parser_version=PARSER_VERSION,
            lexicon_version=self._aliases.version,
        )

    def focus(self, intent: SearchIntent, filters: EffectiveFilters) -> SearchIntent:
        """Narrow the searched words to those that still describe a product once `filters` apply."""
        text = intent.normalized_query
        folded = fold_for_matching(text)
        quiet = self._aliases.quiet
        country = self._every_match(folded, quiet.whole_country, intent.understood)
        gift = self._every_match(folded, quiet.gift, intent.understood)
        filler = self._every_match(folded, quiet.filler, intent.understood)

        category_applies = (
            "category" not in filters.ignored_inferred
            and filters.category_slug == intent.inferred_category_slug
        )
        category = [span for span in intent.understood if span.names == ("category",)]
        cuts = [
            *(span for span in intent.understood if span not in category or not category_applies),
            *country,
        ]

        def words(*also: _Span | IntentSpan) -> str:
            return _without(text, [*cuts, *also])

        keywords = words(*gift, *filler)
        described = _describes(keywords)
        return intent.model_copy(
            update={
                "semantic_text": words() if described or gift else "",
                "keywords": keywords,
                "wants_gift": bool(gift),
                "names_category": described and not _describes(words(*gift, *filler, *category)),
            }
        )

    @staticmethod
    def _every_match(
        text: str, aliases: tuple[Alias, ...], taken: Sequence[IntentSpan]
    ) -> list[_Span]:
        spans = (
            _Span(*match.span()) for alias in aliases for match in alias.pattern.finditer(text)
        )
        return [span for span in spans if not _overlaps(span, taken)]

    def _parse_prices(self, text: str, taken: list[_Span]) -> tuple[Decimal | None, Decimal | None]:
        for pattern in self._aliases.price.range_patterns:
            for match in pattern.finditer(text):
                span = _Span(*match.span(), names=("min_price", "max_price"))
                if _overlaps(span, taken) or self._names_foreign_currency(text, span):
                    continue
                low, high = _decimal(match.group(1)), _decimal(match.group(2))
                if low is None or high is None:
                    continue
                taken.append(span)
                return (low, high) if low <= high else (high, low)

        max_price = self._bounded_price(text, self._aliases.price.max_aliases, taken, "max_price")
        min_price = self._bounded_price(text, self._aliases.price.min_aliases, taken, "min_price")
        return min_price, max_price

    def _bounded_price(
        self, text: str, aliases: tuple[Alias, ...], taken: list[_Span], name: InferredName
    ) -> Decimal | None:
        for alias in sorted(aliases, key=lambda a: len(a.phrase), reverse=True):
            for match in alias.pattern.finditer(text):
                number = _TRAILING_NUMBER.match(text, match.end())
                value = _decimal(number.group(1)) if number else None
                if value is None:
                    number = _WORD_NUMBER.match(text, match.end())
                    value = _words_to_decimal(number.group(1)) if number else None
                if number is None or value is None:
                    continue
                span = _Span(match.start(), number.end(), names=(name,))
                if _overlaps(span, taken) or self._names_foreign_currency(text, span):
                    continue
                taken.append(span)
                return value
        return None

    def _names_foreign_currency(self, text: str, span: _Span) -> bool:
        window = text[max(0, span.start - _CURRENCY_WINDOW) : span.end + _CURRENCY_WINDOW]
        return self._aliases.price.currency_pattern.search(window) is not None

    def _parse_availability(self, text: str, taken: list[_Span]) -> bool:
        found = self._first_match(text, self._aliases.availability, taken, "in_stock_only")
        return found is not None

    def _parse_sort(self, text: str, taken: list[_Span]) -> SortKey | None:
        for key, aliases in self._aliases.sorts.items():
            if self._first_match(text, aliases, taken, "sort") is not None:
                return key  # type: ignore[return-value]
        return None

    def _first_match(
        self, text: str, aliases: tuple[Alias, ...], taken: list[_Span], name: InferredName
    ) -> _Span | None:
        for alias in sorted(aliases, key=lambda a: len(a.phrase), reverse=True):
            match = alias.pattern.search(text)
            if match is None:
                continue
            span = _Span(*match.span(), names=(name,))
            if _overlaps(span, taken):
                continue
            taken.append(span)
            return span
        return None

    def _parse_category(
        self, text: str, semantic_text: str, language: str = "en"
    ) -> tuple[str | None, _Span | None]:
        best: str | None = None
        matches: dict[str, _AliasMatch] = {}
        positions: list[tuple[int, str]] = []
        for slug, category in self._aliases.categories.items():
            match = self._best_alias(text, semantic_text, category.aliases, "category")
            if match is None:
                continue
            matches[slug] = match
            if best is None or match.length > matches[best].length:
                best = slug
            position = self._alias_position(text, semantic_text, category.aliases)
            if position is not None:
                positions.append((position, slug))

        if len(matches) > 1:
            best = self._head_category(positions, language)
        return best, matches[best].span if best else None

    @staticmethod
    def _head_category(matched: list[tuple[int, str]], language: str) -> str:
        matched.sort()
        return matched[0][1] if language == "ar" else matched[-1][1]

    def _alias_position(
        self, text: str, semantic_text: str, aliases: tuple[Alias, ...]
    ) -> int | None:
        earliest: int | None = None
        for alias in aliases:
            found = alias.pattern.search(text)
            if found is None:
                continue
            if not alias.strong and not self._weak_alias_applies(alias, semantic_text):
                continue
            if earliest is None or found.start() < earliest:
                earliest = found.start()
        return earliest

    def _parse_origin(self, text: str, semantic_text: str) -> tuple[str | None, _Span | None]:
        key: str | None = None
        best: _AliasMatch | None = None
        for candidate, place in self._aliases.places.items():
            match = self._best_alias(text, semantic_text, place.aliases, "origin")
            if match is not None and (best is None or match.length > best.length):
                key, best = candidate, match
        return key, best.span if best else None

    def _best_alias(
        self, text: str, semantic_text: str, aliases: tuple[Alias, ...], name: InferredName
    ) -> _AliasMatch | None:
        best: _AliasMatch | None = None
        for alias in aliases:
            found = alias.pattern.search(text)
            if found is None:
                continue
            if not alias.strong and not self._weak_alias_applies(alias, semantic_text):
                continue
            if best is None or len(alias.phrase) > best.length:
                best = _AliasMatch(len(alias.phrase), _Span(*found.span(), names=(name,)))
        return best

    def _weak_alias_applies(self, alias: Alias, semantic_text: str) -> bool:
        alias_tokens = set(tokenize(alias.phrase))
        extra = [
            token
            for token in tokenize(fold_for_matching(semantic_text))
            if token not in alias_tokens and token not in _STOPWORDS and not token.isdigit()
        ]
        return len(extra) <= self._aliases.weak_alias_max_extra_tokens

    @staticmethod
    def _strip(text: str, taken: list[_Span]) -> str:
        if not taken:
            return text
        keep: list[str] = []
        cursor = 0
        for span in sorted(taken, key=lambda s: s.start):
            keep.append(text[cursor : span.start])
            cursor = max(cursor, span.end)
        keep.append(text[cursor:])
        return re.sub(r"\s+", " ", " ".join(keep)).strip()


def _segments(
    raw: str, normalized: str, understood: Sequence[IntentSpan]
) -> tuple[QuerySegment, ...]:
    offsets = raw_offsets(raw, normalized) if understood else None
    segments: list[QuerySegment] = []
    cursor = 0
    for span in understood if offsets else ():
        first, last = span.start, span.end - 1
        while normalized[first] == " ":
            first += 1
        while normalized[last] == " ":
            last -= 1
        start, end = offsets[first][0], offsets[last][1]
        if start > cursor:
            segments.append(QuerySegment(text=raw[cursor:start]))
        segments.append(QuerySegment(text=raw[start:end], names=span.names))
        cursor = end
    if cursor < len(raw):
        segments.append(QuerySegment(text=raw[cursor:]))
    return tuple(segments)


def _leftover(segments: Sequence[QuerySegment]) -> str:
    kept: list[str] = []
    for segment in segments:
        if segment.names:
            continue
        words = segment.text.split()
        while words and _is_stopword(words[0]):
            words.pop(0)
        while words and _is_stopword(words[-1]):
            words.pop()
        kept.extend(words)
    return " ".join(kept)


def resolve_filters(
    intent: SearchIntent,
    aliases: AliasLibrary,
    *,
    explicit: ExplicitFilters | None = None,
    ignore_inferred: tuple[str, ...] = (),
) -> EffectiveFilters:
    explicit = explicit or ExplicitFilters()
    suppressed = {name for name in ignore_inferred if name in INFERRED_NAMES}

    inferred: dict[str, str] = {}

    def take(name: str, value):
        if value is None or name in suppressed:
            return None
        inferred[name] = str(value)
        return value

    category = take("category", intent.inferred_category_slug)
    origin_key = take("origin", intent.inferred_origin)
    min_price = take("min_price", intent.inferred_min_price)
    max_price = take("max_price", intent.inferred_max_price)
    in_stock = take("in_stock_only", intent.inferred_in_stock_only)
    sort = take("sort", intent.inferred_sort)

    if "origin" in inferred:
        inferred["origin"] = aliases.label_for_place(inferred["origin"])
    if "category" in inferred:
        inferred["category"] = aliases.label_for_category(inferred["category"])

    effective_category = explicit.category_slug or category
    effective_origin_key = explicit.origin or origin_key
    effective_min = explicit.min_price if explicit.min_price is not None else min_price
    effective_max = explicit.max_price if explicit.max_price is not None else max_price
    effective_stock = (
        explicit.in_stock_only if explicit.in_stock_only is not None else bool(in_stock)
    )

    if effective_min is not None and effective_max is not None and effective_min > effective_max:
        raise SearchValidationError(
            f"The minimum price ({effective_min}) is higher than the maximum ({effective_max}).",
            details={"min_price": str(effective_min), "max_price": str(effective_max)},
        )

    if explicit.sort is not None:
        effective_sort: SortKey = explicit.sort
    elif sort is not None:
        effective_sort = sort  # type: ignore[assignment]
    elif intent.semantic_text or intent.normalized_query:
        effective_sort = "relevance"
    else:
        effective_sort = "newest"

    origins = aliases.origins_for(effective_origin_key) if effective_origin_key else ()

    return EffectiveFilters(
        category_slug=effective_category,
        origins=origins,
        origin_key=effective_origin_key,
        min_price=effective_min,
        max_price=effective_max,
        in_stock_only=effective_stock,
        sort=effective_sort,
        inferred_filters=inferred,
        ignored_inferred=tuple(sorted(suppressed)),
    )
