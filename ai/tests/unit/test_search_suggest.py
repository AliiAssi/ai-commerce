from __future__ import annotations

import pytest

from app.application.dtos.search_dto import SearchQuery, Widening
from app.application.llm.embedding_providers import EmbeddingProviders
from app.application.rerank.ireranker import IReranker, PassthroughReranker
from app.application.search.parser import SearchValidationError
from app.core.vector_schema import EMBEDDING_VECTOR_DIMENSIONS
from tests.unit.fakes import FakeEmbeddingClient
from tests.unit.test_search_service_cutoff import FakeSearchRepository, build, smart_settings


class Untouchable(IReranker):
    @property
    def version(self) -> str:
        return "untouchable"

    async def rerank(self, intent, candidates, *, window):
        raise AssertionError("suggestions must not wait for the reranker")


def suggesting(repository, *, embedder=None, **overrides):
    client = embedder or FakeEmbeddingClient(dimensions=EMBEDDING_VECTOR_DIMENSIONS)
    return build(
        repository, Untouchable(), smart_settings(**overrides), EmbeddingProviders(primary=client)
    )


class TestSuggest:
    async def test_it_answers_without_the_reranker(self):
        service = suggesting(FakeSearchRepository([4, 2], total=9))

        result = await service.suggest(SearchQuery(q="something sweet", page_size=4))

        assert (result.product_ids, result.total, result.mode) == ([4, 2], 9, "hybrid")
        assert result.total_is_exact is True

    async def test_its_count_is_only_an_estimate_when_a_reranker_will_judge_the_page(self):
        service = suggesting(FakeSearchRepository([4, 2]), RERANKER_PROVIDER="gemini")

        assert (await service.suggest(SearchQuery(q="something sweet"))).total_is_exact is False

    async def test_a_filters_only_count_is_exact_either_way(self):
        repository = FakeSearchRepository([4, 2], filters_only=True)
        service = suggesting(repository, RERANKER_PROVIDER="gemini")

        assert (await service.suggest(SearchQuery(q="under $40"))).total_is_exact is True

    async def test_the_vector_is_kept_so_pressing_enter_reuses_it(self):
        repository = FakeSearchRepository([1])

        await suggesting(repository).suggest(SearchQuery(q="something sweet"))

        assert len(repository.stored) == 1

    async def test_past_its_allowance_it_matches_words_and_does_not_call_that_a_fault(self):
        client = FakeEmbeddingClient(dimensions=EMBEDDING_VECTOR_DIMENSIONS)
        repository = FakeSearchRepository([1])
        service = suggesting(repository, embedder=client, SEARCH_SUGGEST_EMBEDS_PER_MINUTE=1)

        await service.suggest(SearchQuery(q="something sweet"))
        result = await service.suggest(SearchQuery(q="something sour"))

        assert len(client.query_calls) == 1
        assert result.degraded is False
        assert result.product_ids == [1]

    async def test_a_contradictory_range_is_a_validation_error(self):
        with pytest.raises(SearchValidationError):
            await suggesting(FakeSearchRepository([])).suggest(SearchQuery(q="over 50 under 20"))


class TestInterpret:
    def test_it_reads_a_query_without_touching_the_store(self):
        service = suggesting(repository=None)

        understanding = service.interpret(SearchQuery(q="soap from Tripoli"))

        assert [part.name for part in understanding.parts] == ["category", "origin"]

    def test_a_contradictory_range_is_still_described(self):
        understanding = suggesting(repository=None).interpret(SearchQuery(q="over 50 under 20"))

        assert [part.value for part in understanding.parts] == ["50", "20"]


class TestWidening:
    async def widening(self, query: str, repository: FakeSearchRepository, **overrides):
        service = build(repository, PassthroughReranker(), smart_settings(**overrides))
        return (await service.search(SearchQuery(q=query))).widening

    async def test_it_names_the_condition_that_hides_the_most(self):
        repository = FakeSearchRepository([1, 2], without={"origin": 3, "max_price": 9})

        assert await self.widening("sweet from Tripoli under $15", repository) == Widening(
            name="max_price", extra=7
        )

    async def test_it_stays_quiet_when_nothing_is_hidden(self):
        repository = FakeSearchRepository([1, 2], without={"origin": 2, "max_price": 2})

        assert await self.widening("sweet from Tripoli under $15", repository) is None

    async def test_it_is_not_asked_for_a_full_shelf(self):
        repository = FakeSearchRepository([1, 2, 3, 4, 5], without={"origin": 30})

        assert await self.widening("sweet from Tripoli", repository) is None
        assert repository.widened == []

    async def test_a_gift_search_is_never_widened(self):
        repository = FakeSearchRepository([1], without={"max_price": 30})

        assert await self.widening("gift for my mother under $15", repository) is None

    async def test_dropping_the_category_is_only_offered_for_an_empty_shelf(self):
        few = FakeSearchRepository([1], filters_only=True, without={"category": 9})
        none = FakeSearchRepository([], filters_only=True, without={"category": 9})

        assert await self.widening("soap from Tripoli", few) is None
        assert await self.widening("soap from Tripoli", none) == Widening(name="category", extra=9)

    async def test_items_that_only_fit_the_filters_are_not_widened_further(self):
        repository = FakeSearchRepository([1], filters_only=True, without={"max_price": 30})

        assert await self.widening("zzzznotathing under $15", repository) is None

    async def test_no_number_is_promised_when_a_reranker_will_judge_the_page(self):
        repository = FakeSearchRepository([1, 2], without={"origin": 9})

        assert await self.widening(
            "sweet from Tripoli", repository, RERANKER_PROVIDER="gemini"
        ) == Widening(name="origin", extra=None)

    async def test_only_the_first_page_offers_it(self):
        repository = FakeSearchRepository([1], without={"origin": 9})
        service = build(repository, PassthroughReranker(), smart_settings())

        assert (await service.search(SearchQuery(q="sweet from Tripoli", page=2))).widening is None
