from __future__ import annotations

from decimal import Decimal

import pytest

from app.application.dtos.search_dto import ExplicitFilters
from app.application.search.parser import IntentParser
from app.application.search.understanding import describe
from app.core.search_aliases import load_aliases


@pytest.fixture(scope="module")
def understand():
    aliases = load_aliases()
    parser = IntentParser(aliases)

    def run(query: str, **kwargs):
        return describe(parser.parse(query), aliases, **kwargs)

    return run


def states(understanding) -> dict[str, str]:
    return {part.name: part.state for part in understanding.parts}


def test_parts_come_in_one_order_whatever_the_shopper_typed_first(understand):
    names = [
        part.name
        for part in understand("in stock, cheapest, under $30 and over $10 from Tripoli soap").parts
    ]

    assert names == ["category", "origin", "min_price", "max_price", "in_stock_only", "sort"]


def test_places_and_categories_are_named_in_both_languages(understand):
    category, origin = understand("soap from Tripoli").parts

    assert (category.value, category.label) == ("soap-skincare", "Soap & Skincare")
    assert (origin.value, origin.label, origin.label_ar) == ("tripoli", "Tripoli", "طرابلس")


def test_a_price_keeps_its_plain_number(understand):
    (part,) = understand("under $14.50").parts

    assert (part.name, part.value) == ("max_price", "14.50")


def test_a_part_the_shopper_removed_is_off_and_still_listed(understand):
    assert states(understand("soap from Tripoli", ignore_inferred=("origin",))) == {
        "category": "on",
        "origin": "off",
    }


def test_a_different_choice_replaces_the_understood_one(understand):
    explicit = ExplicitFilters(category_slug="ceramics", max_price=Decimal(50))

    assert states(understand("soap under 20", explicit=explicit)) == {
        "category": "replaced",
        "max_price": "replaced",
    }


def test_choosing_what_was_already_understood_is_no_change(understand):
    explicit = ExplicitFilters(category_slug="soap-skincare", max_price=Decimal("20.00"))

    assert states(understand("soap under 20", explicit=explicit)) == {
        "category": "on",
        "max_price": "on",
    }


def test_a_contradictory_range_is_described_rather_than_rejected(understand):
    assert states(understand("over $50 under $20")) == {"min_price": "on", "max_price": "on"}


def test_words_no_filter_covers_are_left_over(understand):
    result = understand("something sweet from Tripoli")

    assert result.leftover == "sweet"
    assert [segment.text for segment in result.segments] == ["something sweet from ", "Tripoli"]


def test_nothing_understood_is_an_empty_list(understand):
    result = understand("blorptang")

    assert result.parts == []
    assert result.leftover == "blorptang"


def test_an_empty_query_has_nothing_to_describe(understand):
    result = understand("")

    assert (result.parts, result.segments, result.leftover) == ([], [], "")


@pytest.mark.parametrize(
    ("query", "marked"),
    [
        ("soap from Tripoli under $15", ["soap", "Tripoli", "under $15"]),
        ("something sweet for guests", []),
        ("blown glass from the south", ["blown glass", "the south"]),
        ("زجاج من الجنوب تحت ٥٠", ["زجاج", "الجنوب", "تحت ٥٠"]),
    ],
)
def test_the_storefront_examples_are_read_the_way_the_storefront_draws_them(
    understand, query: str, marked: list[str]
):
    assert [part.text for part in understand(query).segments if part.names] == marked
