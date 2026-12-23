from __future__ import annotations

from typing import Any

from app.application.dtos.search_dto import (
    ExplicitFilters,
    InferredName,
    PartState,
    SearchIntent,
    Understanding,
    UnderstoodPart,
)
from app.core.search_aliases import AliasLibrary


def describe(
    intent: SearchIntent,
    aliases: AliasLibrary,
    *,
    explicit: ExplicitFilters | None = None,
    ignore_inferred: tuple[str, ...] = (),
) -> Understanding:
    explicit = explicit or ExplicitFilters()
    readings: tuple[tuple[InferredName, Any, Any], ...] = (
        ("category", intent.inferred_category_slug, explicit.category_slug),
        ("origin", intent.inferred_origin, explicit.origin),
        ("min_price", intent.inferred_min_price, explicit.min_price),
        ("max_price", intent.inferred_max_price, explicit.max_price),
        ("in_stock_only", intent.inferred_in_stock_only, explicit.in_stock_only),
        ("sort", intent.inferred_sort, explicit.sort),
    )

    parts: list[UnderstoodPart] = []
    for name, value, chosen in readings:
        if value is None:
            continue
        state: PartState = "on"
        if chosen is not None and chosen != value:
            state = "replaced"
        elif name in ignore_inferred:
            state = "off"
        text = str(value).lower() if isinstance(value, bool) else str(value)
        label, label_ar = _labels(name, text, aliases)
        parts.append(
            UnderstoodPart(name=name, value=text, label=label, label_ar=label_ar, state=state)
        )

    return Understanding(
        language=intent.language,
        segments=list(intent.segments),
        parts=parts,
        leftover=intent.leftover,
    )


def _labels(name: InferredName, value: str, aliases: AliasLibrary) -> tuple[str, str]:
    if name == "category":
        return aliases.label_for_category(value), aliases.label_for_category(value, arabic=True)
    if name == "origin":
        return aliases.label_for_place(value), aliases.label_for_place(value, arabic=True)
    return value, value
