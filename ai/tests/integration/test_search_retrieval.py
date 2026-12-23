from __future__ import annotations

import os
from decimal import Decimal

import pytest

from app.application.dtos.search_dto import ExplicitFilters, RetrievalRequest
from app.application.iservices.iindex_service import IIndexService
from app.application.search.parser import IntentParser, resolve_filters
from app.core.container import container, open_scope
from app.core.index_state import IndexCoverage
from app.core.search_aliases import AliasLibrary
from app.infrastructure.irepositories.isearch_repository import ISearchRepository

pytestmark = pytest.mark.skipif(
    not os.environ.get("TEST_DATABASE_URL"), reason="TEST_DATABASE_URL not set"
)


@pytest.fixture(params=["catalog_vector", "documents"])
async def search(request, app, beit_catalog):
    if request.param == "documents":
        service = container.resolve(IIndexService)
        await service.sweep()
        await service.drain(max_batches=50)
        await service.refresh_coverage()
        assert container.resolve(IndexCoverage).ready, "the document leg was not actually engaged"

    async def run(query: str, *, explicit=None, ignore_inferred=(), page=1, page_size=10):
        aliases = container.resolve(AliasLibrary)
        parser = IntentParser(aliases)
        intent = parser.parse(query)
        filters = resolve_filters(
            intent, aliases, explicit=explicit, ignore_inferred=ignore_inferred
        )
        async with open_scope() as scope:
            result = await scope.resolve(ISearchRepository).retrieve(
                RetrievalRequest.of(
                    parser.focus(intent, filters), filters, page=page, page_size=page_size
                )
            )
        return [beit_catalog[pid] for pid in result.product_ids], result

    return run


class TestEnglishCorpus:
    async def test_a_budget_narrows_to_the_everyday_oil(self, search):
        names, result = await search("olive oil for frying under $25")

        assert names[0] == "Everyday Cooking Olive Oil"
        assert "Koura Valley First Press" not in names
        assert result.total == len(names)

    async def test_a_descriptive_query_reaches_across_categories(self, search):
        names, _ = await search("something for a Lebanese coffee ritual")

        assert "Lebanese Coffee with Cardamom" in names[:5]
        assert "Copper Coffee Set" in names[:5]

    async def test_exact_phrase_beats_a_partial_name_match(self, search):
        names, _ = await search("green bowls for a mezze table")

        assert names[0] == "Olive-Glaze Mezze Bowls, set of six"

    async def test_an_origin_resolves_both_catalog_spellings(self, search):
        names, _ = await search("traditional soap from Tripoli")

        assert set(names) == {"Tripoli Olive Oil Soap", "Laurel and Olive Soap, aged nine months"}

    async def test_origin_and_price_together(self, search):
        names, _ = await search("housewarming gift under $30 from Bcharre")

        assert set(names) == {
            "Cedar Coasters, set of six",
            "Mountain Wildflower Honey",
            "Beeswax and Olive Candle",
        }

    async def test_availability_excludes_the_sold_out_product(self, search):
        names, _ = await search("available sour ingredient for fattoush")

        assert names[0] == "Pomegranate Molasses"
        assert "Single-Origin Sumac" not in names

    async def test_a_region_reaches_its_towns(self, search):
        names, _ = await search("handmade recycled glass drinkware from south Lebanon")

        assert "Recycled Glass Pitcher" in names[:3]
        assert "Sarafand Hand-Blown Tumblers, set of four" in names[:3]

    async def test_an_exact_product_name_ranks_first(self, search):
        names, _ = await search("Baladi Extra Virgin Olive Oil")

        assert names[0] == "Baladi Extra Virgin Olive Oil"

    async def test_nonsense_returns_nothing(self, search):
        names, result = await search("zzzznotathing")

        assert names == []
        assert result.total == 0


class TestCategoryNames:
    async def test_everything_in_the_category_fits_with_word_matches_first(self, search):
        names, _ = await search("pottery from Beit Chabab")

        assert names[0] == "Terracotta Herb Pot"
        assert {"Beit Chabab Terracotta Pitcher", "Clay Water Jar"} < set(names)

    async def test_a_description_is_still_matched_word_by_word(self, search):
        names, _ = await search("olive oil for frying")

        assert names[0] == "Everyday Cooking Olive Oil"


class TestTrigramLeg:
    @pytest.mark.parametrize(
        ("query", "expected"),
        [
            ("rakweh", "Hammered Copper Rakwe"),
            ("rakwe", "Hammered Copper Rakwe"),
            ("zaatar", "Wild Mountain Za'atar"),
            ("zatar", "Wild Mountain Za'atar"),
            ("freekeh", "Smoked Freekeh"),
            ("makdous", "Makdous, Stuffed Baby Aubergines"),
        ],
    )
    async def test_transliteration_variants_still_find_the_product(
        self, search, query: str, expected: str
    ):
        names, _ = await search(query)

        assert expected in names

    @pytest.mark.parametrize(
        ("query", "expected"),
        [
            ("bakl", "Pistachio Baklava, box of sixteen"),
            ("baclava", "Pistachio Baklava, box of sixteen"),
            ("za'atr", "Wild Mountain Za'atar"),
            ("tripolli", "Tripoli Olive Oil Soap"),
        ],
    )
    async def test_a_slip_or_a_half_typed_word_finds_what_it_was_going_to_be(
        self, search, query: str, expected: str
    ):
        names, _ = await search(query)

        assert expected in names

    @pytest.mark.parametrize("query", ["laptop charger", "leather wallet", "bluetooth speaker"])
    async def test_a_word_the_store_never_uses_is_not_bent_into_one_it_does(
        self, search, query: str
    ):
        names, _ = await search(query)

        assert names == []

    async def test_a_sold_out_product_is_still_findable(self, search):
        names, _ = await search("rakweh")

        assert "Hammered Copper Rakwe" in names

    @pytest.mark.parametrize("query", ["copper tray for serving", "a cover for my cushion"])
    async def test_a_correctly_spelt_word_is_never_guessed_at(self, search, query: str):
        _, result = await search(query)

        assert result.total > 0
        assert result.trigram_hits == 0


class TestFiltersOnly:
    async def test_a_query_of_pure_constraints_browses(self, search):
        names, result = await search("in stock under $10")

        assert result.filters_only is True
        assert names
        assert "Coarse Bulgur" in names

    async def test_an_arabic_query_still_applies_its_filters(self, search):
        names, _ = await search("صابون تقليدي من طرابلس")

        assert set(names) == {"Tripoli Olive Oil Soap", "Laurel and Olive Soap, aged nine months"}

    async def test_an_arabic_query_combining_three_constraints(self, search):
        names, _ = await search("منتجات متوفرة من البقاع بأقل من ١٥ دولار")

        assert set(names) == {
            "Pomegranate Molasses",
            "Pickled Wild Cucumbers",
            "Coarse Bulgur",
            "Damascene Rose Water",
            "Wild Mountain Za'atar",
        }

    async def test_an_unmatched_query_with_no_filters_stays_empty(self, search):
        _, result = await search("zzzznotathing")

        assert result.total == 0


class TestSorting:
    async def test_an_explicit_sort_reorders_the_matched_set(self, search):
        names, result = await search("cheapest ceramics")

        assert names[0] == "Terracotta Herb Pot"
        assert result.total == 6

    async def test_a_non_relevance_sort_does_not_widen_the_result_set(self, search):
        relevance, _ = await search("soap from Tripoli")
        by_price, _ = await search("soap from Tripoli", explicit=ExplicitFilters(sort="price_asc"))

        assert set(relevance) == set(by_price)
        assert by_price[0] == "Tripoli Olive Oil Soap"

    async def test_out_of_stock_ranks_below_an_equally_relevant_in_stock_product(self, search):
        names, _ = await search("copper")
        sold_out = names.index("Hammered Copper Rakwe")

        assert sold_out > 0


class TestPagination:
    async def test_pages_partition_the_result_set(self, search):
        first, result = await search("olive", page=1, page_size=3)
        second, _ = await search("olive", page=2, page_size=3)

        assert len(first) == 3
        assert set(first) & set(second) == set()
        assert result.total > 3

    async def test_the_total_counts_the_matched_set_not_the_page(self, search):
        _, result = await search("olive", page=1, page_size=2)

        assert result.total > result.page_size

    async def test_a_page_past_the_end_is_empty_but_the_total_holds(self, search):
        names, result = await search("olive", page=99, page_size=10)

        assert names == []
        assert result.total > 0


class TestFilterPrecedence:
    async def test_an_explicit_category_overrides_the_inferred_one(self, search):
        names, _ = await search("soap under 20", explicit=ExplicitFilters(category_slug="ceramics"))

        assert names
        assert "Tripoli Olive Oil Soap" not in names

    async def test_removing_an_inferred_origin_widens_the_result(self, search):
        query = "housewarming gift under $30 from Bcharre"
        narrow, _ = await search(query, page_size=50)
        wide, _ = await search(query, ignore_inferred=("origin",), page_size=50)

        assert set(narrow) < set(wide)

    async def test_an_explicit_price_replaces_the_inferred_one(self, search):
        names, _ = await search(
            "olive oil under $25", explicit=ExplicitFilters(max_price=Decimal(20))
        )

        assert "Baladi Extra Virgin Olive Oil" not in names


class TestArchivedProducts:
    async def test_archived_products_never_appear(self, search, archive_product):
        before, _ = await search("rakweh")
        assert "Hammered Copper Rakwe" in before

        await archive_product("Hammered Copper Rakwe")

        after, _ = await search("rakweh")
        assert "Hammered Copper Rakwe" not in after


class TestCatalogTerms:
    async def test_the_shipped_lexicon_describes_the_live_catalog(self, app, beit_catalog):
        async with open_scope() as scope:
            terms = await scope.resolve(ISearchRepository).catalog_terms()

        container.resolve(AliasLibrary).validate_against_catalog(
            category_slugs=terms.category_slugs, origins=terms.origins
        )


class TestTotalsWithout:
    @pytest.fixture
    def totals(self, search):
        async def run(query: str, *names: str) -> dict[str, int]:
            aliases = container.resolve(AliasLibrary)
            parser = IntentParser(aliases)
            intent = parser.parse(query)
            filters = resolve_filters(intent, aliases)
            async with open_scope() as scope:
                return await scope.resolve(ISearchRepository).totals_without(
                    RetrievalRequest.of(parser.focus(intent, filters), filters), names
                )

        return run

    @pytest.mark.parametrize(
        ("query", "name"),
        [
            ("soap from Tripoli under $10", "origin"),
            ("soap from Tripoli under $10", "max_price"),
            ("olive oil over $30", "min_price"),
            ("copper in stock under $80", "in_stock_only"),
        ],
    )
    async def test_each_total_is_what_the_shopper_gets_without_that_filter(
        self, search, totals, query: str, name: str
    ):
        _, widened = await search(query, ignore_inferred=(name,))

        assert await totals(query, name) == {name: widened.total}

    async def test_several_filters_are_counted_at_once(self, search, totals):
        _, narrow = await search("soap from Tripoli under $10")
        counted = await totals("soap from Tripoli under $10", "origin", "max_price")

        assert set(counted) == {"origin", "max_price"}
        assert all(total >= narrow.total for total in counted.values())

    async def test_a_filter_that_is_not_applied_is_not_counted(self, totals):
        assert await totals("soap from Tripoli", "max_price", "in_stock_only") == {}

    async def test_filters_alone_are_counted_against_the_whole_store(self, search, totals):
        _, widened = await search("from Tripoli", ignore_inferred=("max_price",))

        assert await totals("from Tripoli under $5", "max_price") == {"max_price": widened.total}
