from __future__ import annotations

import logging

import httpx
import pytest

from app.application.dtos.search_dto import SearchIntent
from app.application.rerank.cached_reranker import CachedReranker
from app.application.rerank.gemini_reranker import GeminiReranker
from app.application.rerank.hf_reranker import HuggingFaceReranker
from app.application.rerank.ireranker import (
    ERROR_BAD_REQUEST,
    ERROR_MALFORMED,
    ERROR_MODEL_NOT_FOUND,
    ERROR_QUOTA_EXHAUSTED,
    ERROR_RATE_LIMITED,
    ERROR_UNAUTHORIZED,
    ERROR_UNAVAILABLE,
    RERANK_APPLIED,
    RERANK_SKIPPED,
    RERANK_UNAVAILABLE,
    IReranker,
    PassthroughReranker,
    RerankCandidate,
    RerankError,
    RerankResult,
    classify_http_error,
)
from app.application.rerank.openrouter_reranker import OpenRouterReranker
from app.application.rerank.reranker_chain import RerankerChain
from app.application.rerank.resilient_reranker import ResilientReranker
from app.core.config import Settings
from app.core.prompts import load_prompts
from app.core.registry import _build_reranker

MOLASSES = RerankCandidate(
    product_id=11,
    document_text=(
        "Name: Pomegranate Molasses\nCategory: Pantry\nOrigin: Bekaa\n"
        "Description: Thick tart syrup reduced from sour pomegranates, the souring agent in "
        "fattoush and muhammara."
    ),
)
BASKET = RerankCandidate(
    product_id=22,
    document_text=(
        "Name: Reed Serving Basket\nCategory: Home\nOrigin: Tripoli\n"
        "Description: Hand-woven reed basket for bread and fruit."
    ),
)
SUMAC = RerankCandidate(
    product_id=33,
    document_text=(
        "Name: Sumac\nCategory: Spices\nOrigin: Akkar\n"
        "Description: Tangy crimson ground sumac berries for salads and fattoush."
    ),
)


def intent(text: str = "شيء حامض للفتوش", *, semantic: str | None = None) -> SearchIntent:
    return SearchIntent(
        original_query=text,
        normalized_query=text,
        semantic_text=text if semantic is None else semantic,
        language="ar",
        parser_version="test-1",
        lexicon_version=1,
    )


def settings(**overrides) -> Settings:
    base = {
        "DATABASE_URL": "postgresql://u:p@localhost/db",
        "INTERNAL_API_KEY": "k" * 32,
        "MCP_BEARER_TOKEN": "t" * 32,
        "LLM_API_KEY": "o" * 32,
        "RERANKER_MODEL": "nvidia/llama-nemotron-rerank-vl-1b-v2:free",
        "RERANKER_API_KEY": "secret-key",
    }
    return Settings(**{**base, **overrides})


def transport(handler) -> httpx.AsyncClient:
    return httpx.AsyncClient(
        base_url="https://example.invalid", transport=httpx.MockTransport(handler)
    )


class TestTheOpenRouterAdapter:
    async def test_it_maps_scores_back_by_index_not_by_position(self):
        def handler(request: httpx.Request) -> httpx.Response:
            return httpx.Response(
                200,
                json={
                    "id": "gen-rerank-1-abc",
                    "model": "nvidia/llama-nemotron-rerank-vl-1b-v2:free",
                    "usage": {"search_units": 1, "total_tokens": 340},
                    "results": [
                        {"index": 2, "relevance_score": 0.21240908},
                        {"index": 0, "relevance_score": 0.11263894},
                        {"index": 1, "relevance_score": -0.10852146},
                    ],
                },
            )

        adapter = OpenRouterReranker(settings(), transport(handler))
        result = await adapter.rerank(intent(), [MOLASSES, BASKET, SUMAC], window=30)

        assert result.outcome == RERANK_APPLIED
        assert result.product_ids == [SUMAC.product_id, MOLASSES.product_id, BASKET.product_id]

    async def test_it_sends_the_semantic_text_rather_than_the_raw_query(self):
        captured: dict = {}

        def handler(request: httpx.Request) -> httpx.Response:
            import json

            captured.update(json.loads(request.content))
            return httpx.Response(
                200,
                json={"results": [{"index": i, "relevance_score": 0.0} for i in range(2)]},
            )

        parsed = intent("olive oil for frying under $25", semantic="olive oil for frying")
        await OpenRouterReranker(settings(), transport(handler)).rerank(
            parsed, [MOLASSES, BASKET], window=30
        )
        assert captured["query"] == "olive oil for frying"

    async def test_a_spent_allowance_is_not_reported_as_a_bad_key(self):
        def handler(request: httpx.Request) -> httpx.Response:
            return httpx.Response(
                402,
                json={"error": {"code": 402, "message": "Insufficient credits"}},
            )

        adapter = OpenRouterReranker(settings(), transport(handler))
        with pytest.raises(RerankError) as caught:
            await adapter.rerank(intent(), [MOLASSES, BASKET], window=30)
        assert caught.value.code == ERROR_QUOTA_EXHAUSTED
        assert not caught.value.retryable

    async def test_a_genuinely_rejected_key_is_still_unauthorized(self):
        def handler(request: httpx.Request) -> httpx.Response:
            return httpx.Response(401, json={"error": {"code": 401, "message": "No auth"}})

        with pytest.raises(RerankError) as caught:
            await OpenRouterReranker(settings(), transport(handler)).rerank(
                intent(), [MOLASSES, BASKET], window=30
            )
        assert caught.value.code == ERROR_UNAUTHORIZED

    async def test_it_never_leaks_the_provider_s_message(self):
        def handler(request: httpx.Request) -> httpx.Response:
            return httpx.Response(401, json={"error": {"message": "key sk-or-abcdef is revoked"}})

        with pytest.raises(RerankError) as caught:
            await OpenRouterReranker(settings(), transport(handler)).rerank(
                intent(), [MOLASSES, BASKET], window=30
            )
        assert "sk-or-abcdef" not in str(caught.value)

    async def test_a_short_result_list_is_refused(self):
        def handler(request: httpx.Request) -> httpx.Response:
            return httpx.Response(200, json={"results": [{"index": 0, "relevance_score": 0.9}]})

        with pytest.raises(RerankError) as caught:
            await OpenRouterReranker(settings(), transport(handler)).rerank(
                intent(), [MOLASSES, BASKET, SUMAC], window=30
            )
        assert caught.value.code == ERROR_MALFORMED

    async def test_it_identifies_this_service_to_the_router(self):
        adapter = OpenRouterReranker(settings())
        assert adapter._client.headers["http-referer"] == "https://beit.store"
        assert adapter._client.headers["x-openrouter-title"] == "BEIT"
        await adapter._client.aclose()

    async def test_documents_go_up_as_text_not_images(self):
        captured: dict = {}

        def handler(request: httpx.Request) -> httpx.Response:
            import json

            captured.update(json.loads(request.content))
            return httpx.Response(
                200, json={"results": [{"index": i, "relevance_score": 0.0} for i in range(2)]}
            )

        await OpenRouterReranker(settings(), transport(handler)).rerank(
            intent(), [MOLASSES, BASKET], window=30
        )
        assert captured["documents"] == [MOLASSES.document_text, BASKET.document_text]
        assert captured["top_n"] == 2


class TestTheHuggingFaceAdapter:
    def hf_settings(self):
        return settings(RERANKER_PROVIDER="huggingface", RERANKER_MODEL="BAAI/bge-reranker-v2-m3")

    async def test_it_reads_the_batch_shape_the_live_api_actually_returns(self):
        def handler(request: httpx.Request) -> httpx.Response:
            return httpx.Response(
                200,
                json=[
                    [
                        {"label": "LABEL_0", "score": 0.3943418264389038},
                        {"label": "LABEL_0", "score": 0.00009106471406994388},
                        {"label": "LABEL_0", "score": 0.03696860745549202},
                    ]
                ],
            )

        adapter = HuggingFaceReranker(self.hf_settings(), transport(handler))
        result = await adapter.rerank(intent(), [MOLASSES, BASKET, SUMAC], window=30)
        assert result.product_ids == [MOLASSES.product_id, SUMAC.product_id, BASKET.product_id]

    async def test_it_also_reads_the_documented_shape(self):
        def handler(request: httpx.Request) -> httpx.Response:
            return httpx.Response(
                200,
                json=[
                    [{"label": "LABEL_0", "score": 0.39}],
                    [{"label": "LABEL_0", "score": 0.0001}],
                    [{"label": "LABEL_0", "score": 0.04}],
                ],
            )

        adapter = HuggingFaceReranker(self.hf_settings(), transport(handler))
        result = await adapter.rerank(intent(), [MOLASSES, BASKET, SUMAC], window=30)
        assert result.product_ids == [MOLASSES.product_id, SUMAC.product_id, BASKET.product_id]

    async def test_it_sends_one_query_document_pair_per_candidate(self):
        captured: dict = {}

        def handler(request: httpx.Request) -> httpx.Response:
            import json

            captured.update(json.loads(request.content))
            return httpx.Response(200, json=[[{"label": "LABEL_0", "score": 0.1}] * 2])

        await HuggingFaceReranker(self.hf_settings(), transport(handler)).rerank(
            intent(), [MOLASSES, BASKET], window=30
        )
        assert captured["inputs"] == [
            {"text": "شيء حامض للفتوش", "text_pair": MOLASSES.document_text},
            {"text": "شيء حامض للفتوش", "text_pair": BASKET.document_text},
        ]

    async def test_an_unreadable_payload_is_malformed_rather_than_a_crash(self):
        def handler(request: httpx.Request) -> httpx.Response:
            return httpx.Response(200, json={"error": "Model is loading"})

        with pytest.raises(RerankError) as caught:
            await HuggingFaceReranker(self.hf_settings(), transport(handler)).rerank(
                intent(), [MOLASSES, BASKET], window=30
            )
        assert caught.value.code == ERROR_MALFORMED

    async def test_a_spent_monthly_credit_is_quota_not_auth(self):
        def handler(request: httpx.Request) -> httpx.Response:
            return httpx.Response(402, json={"error": "You have exceeded your monthly quota"})

        with pytest.raises(RerankError) as caught:
            await HuggingFaceReranker(self.hf_settings(), transport(handler)).rerank(
                intent(), [MOLASSES, BASKET], window=30
            )
        assert caught.value.code == ERROR_QUOTA_EXHAUSTED


class TestTheGeminiAdapter:
    def adapter(self, handler) -> GeminiReranker:
        return GeminiReranker(
            settings(RERANKER_PROVIDER="gemini", RERANKER_MODEL="gemini-3.5-flash-lite"),
            load_prompts(),
            transport(handler),
        )

    @staticmethod
    def rated(text: str) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "candidates": [{"content": {"parts": [{"text": text}]}}],
                "usageMetadata": {"totalTokenCount": 321},
            },
        )

    async def test_it_orders_by_the_ratings_it_is_given(self):
        result = await self.adapter(lambda _: self.rated("[3, 0, 9]")).rerank(
            intent(), [MOLASSES, BASKET, SUMAC], window=30
        )

        assert result.outcome == RERANK_APPLIED
        assert result.product_ids == [SUMAC.product_id, MOLASSES.product_id, BASKET.product_id]
        assert result.scores == [0.9, 0.3, 0.0]

    async def test_it_asks_for_exactly_one_rating_per_product(self):
        captured: dict = {}

        def handler(request: httpx.Request) -> httpx.Response:
            import json

            captured["path"] = request.url.path
            captured.update(json.loads(request.content))
            return self.rated("[1, 2]")

        await self.adapter(handler).rerank(
            intent("sweet from Tripoli", semantic="sweet"), [MOLASSES, BASKET], window=30
        )

        prompt = captured["contents"][0]["parts"][0]["text"]
        schema = captured["generationConfig"]["responseSchema"]
        assert captured["path"] == "/v1beta/models/gemini-3.5-flash-lite:generateContent"
        assert prompt.startswith("Search: sweet\n")
        assert f"1. {MOLASSES.document_text}" in prompt
        assert f"2. {BASKET.document_text}" in prompt
        assert (schema["minItems"], schema["maxItems"]) == (2, 2)
        assert "BEIT" in captured["systemInstruction"]["parts"][0]["text"]

    async def test_a_rating_outside_the_scale_is_clamped(self):
        result = await self.adapter(lambda _: self.rated("[14, -3]")).rerank(
            intent(), [MOLASSES, BASKET], window=30
        )

        assert result.scores == [1.0, 0.0]

    @pytest.mark.parametrize("text", ["[1]", "[1, 2, 3]", "not json", "{}", '["a", "b"]', ""])
    async def test_anything_but_one_number_each_is_malformed(self, text: str):
        with pytest.raises(RerankError) as caught:
            await self.adapter(lambda _: self.rated(text)).rerank(
                intent(), [MOLASSES, BASKET], window=30
            )
        assert caught.value.code == ERROR_MALFORMED

    async def test_a_blocked_answer_is_malformed_rather_than_a_crash(self):
        def handler(request: httpx.Request) -> httpx.Response:
            return httpx.Response(200, json={"promptFeedback": {"blockReason": "SAFETY"}})

        with pytest.raises(RerankError) as caught:
            await self.adapter(handler).rerank(intent(), [MOLASSES, BASKET], window=30)
        assert caught.value.code == ERROR_MALFORMED

    @pytest.mark.parametrize(
        ("quota", "expected"),
        [
            ("GenerateRequestsPerMinutePerProjectPerModel-FreeTier", ERROR_RATE_LIMITED),
            ("GenerateRequestsPerDayPerProjectPerModel-FreeTier", ERROR_QUOTA_EXHAUSTED),
        ],
    )
    async def test_a_daily_limit_is_told_apart_from_a_busy_minute(self, quota: str, expected: str):
        def handler(request: httpx.Request) -> httpx.Response:
            return httpx.Response(
                429, json={"error": {"details": [{"violations": [{"quotaId": quota}]}]}}
            )

        with pytest.raises(RerankError) as caught:
            await self.adapter(handler).rerank(intent(), [MOLASSES, BASKET], window=30)
        assert caught.value.code == expected

    async def test_it_never_leaks_the_provider_s_message(self):
        def handler(request: httpx.Request) -> httpx.Response:
            return httpx.Response(401, json={"error": {"message": "key AIza-abcdef is revoked"}})

        with pytest.raises(RerankError) as caught:
            await self.adapter(handler).rerank(intent(), [MOLASSES, BASKET], window=30)
        assert "AIza-abcdef" not in str(caught.value)


class TestOrderingRules:
    async def test_ties_stay_in_the_fused_order(self):
        def handler(request: httpx.Request) -> httpx.Response:
            return httpx.Response(
                200,
                json={"results": [{"index": i, "relevance_score": 0.5} for i in range(3)]},
            )

        result = await OpenRouterReranker(settings(), transport(handler)).rerank(
            intent(), [MOLASSES, BASKET, SUMAC], window=30
        )
        assert result.product_ids == [MOLASSES.product_id, BASKET.product_id, SUMAC.product_id]

    async def test_candidates_past_the_window_keep_their_fused_position(self):
        def handler(request: httpx.Request) -> httpx.Response:
            return httpx.Response(
                200,
                json={
                    "results": [
                        {"index": 0, "relevance_score": 0.1},
                        {"index": 1, "relevance_score": 0.9},
                    ]
                },
            )

        result = await OpenRouterReranker(settings(), transport(handler)).rerank(
            intent(), [MOLASSES, BASKET, SUMAC], window=2
        )
        assert result.product_ids == [BASKET.product_id, MOLASSES.product_id, SUMAC.product_id]

    async def test_a_single_candidate_costs_no_provider_call(self):
        def handler(request: httpx.Request) -> httpx.Response:  # pragma: no cover
            raise AssertionError("the provider must not be called for one candidate")

        result = await OpenRouterReranker(settings(), transport(handler)).rerank(
            intent(), [MOLASSES], window=30
        )
        assert result.outcome == RERANK_SKIPPED
        assert result.product_ids == [MOLASSES.product_id]

    async def test_the_passthrough_returns_ids_untouched(self):
        result = await PassthroughReranker().rerank(intent(), [MOLASSES, BASKET], window=30)
        assert result.product_ids == [MOLASSES.product_id, BASKET.product_id]
        assert result.outcome == RERANK_SKIPPED
        assert not result.applied


class TestErrorClassification:
    @pytest.mark.parametrize(
        ("status", "body", "expected"),
        [
            (429, "", ERROR_RATE_LIMITED),
            (402, "", ERROR_QUOTA_EXHAUSTED),
            (402, '{"error":{"message":"Insufficient credits"}}', ERROR_QUOTA_EXHAUSTED),
            (403, "Insufficient account balance. Top up", ERROR_QUOTA_EXHAUSTED),
            (403, "forbidden", ERROR_UNAUTHORIZED),
            (401, "", ERROR_UNAUTHORIZED),
            (429, '{"quotaId":"GenerateRequestsPerDayPerProject"}', ERROR_QUOTA_EXHAUSTED),
            (429, "Rate limit exceeded: free-models-per-day", ERROR_QUOTA_EXHAUSTED),
            (400, "", ERROR_BAD_REQUEST),
            (400, '{"error":{"details":[{"reason":"API_KEY_INVALID"}]}}', ERROR_UNAUTHORIZED),
            (400, "DEGRADED function cannot be invoked", "provider_unavailable"),
            (404, '{"error":{"message":"No endpoints found"}}', ERROR_MODEL_NOT_FOUND),
            (503, "", "provider_unavailable"),
        ],
    )
    def test_statuses_map_to_codes(self, status, body, expected):
        exc = httpx.HTTPStatusError(
            "boom",
            request=httpx.Request("POST", "https://example.invalid"),
            response=httpx.Response(status),
        )
        assert classify_http_error(exc, body) == expected

    def test_only_the_transient_half_is_retryable(self):
        assert RerankError("x", code=ERROR_RATE_LIMITED).retryable
        assert not RerankError("x", code=ERROR_QUOTA_EXHAUSTED).retryable
        assert not RerankError("x", code=ERROR_UNAUTHORIZED).retryable
        assert not RerankError("x", code=ERROR_MODEL_NOT_FOUND).retryable


class TestResilience:
    def failing(self, code):
        class _Boom:
            version = "boom-1"

            async def rerank(self, intent, candidates, *, window):
                raise RerankError("failed", code=code)

        return _Boom()

    async def test_a_provider_failure_returns_the_fused_order_rather_than_raising(self):
        wrapped = ResilientReranker(self.failing("provider_unavailable"), settings())
        result = await wrapped.rerank(intent(), [MOLASSES, BASKET], window=30)
        assert result.outcome == RERANK_UNAVAILABLE
        assert result.product_ids == [MOLASSES.product_id, BASKET.product_id]

    async def test_a_spent_allowance_stops_calling_the_provider_at_all(self):
        calls = 0

        class _Spent:
            version = "spent-1"

            async def rerank(self, intent, candidates, *, window):
                nonlocal calls
                calls += 1
                raise RerankError("no balance", code=ERROR_QUOTA_EXHAUSTED)

        wrapped = ResilientReranker(_Spent(), settings())
        for _ in range(5):
            result = await wrapped.rerank(intent(), [MOLASSES, BASKET], window=30)
            assert result.product_ids == [MOLASSES.product_id, BASKET.product_id]
        assert calls == 1, "a spent allowance must be probed once, not once per search"
        assert wrapped.is_open

    async def test_a_retired_model_stops_calling_the_provider_at_all(self):
        calls = 0

        class _Retired:
            version = "retired-1"

            async def rerank(self, intent, candidates, *, window):
                nonlocal calls
                calls += 1
                raise RerankError("no endpoints", code=ERROR_MODEL_NOT_FOUND)

        wrapped = ResilientReranker(_Retired(), settings())
        for _ in range(5):
            result = await wrapped.rerank(intent(), [MOLASSES, BASKET], window=30)
            assert result.product_ids == [MOLASSES.product_id, BASKET.product_id]
        assert calls == 1
        assert wrapped.is_open

    async def test_an_ordinary_failure_still_takes_the_configured_threshold(self):
        calls = 0

        class _Flaky:
            version = "flaky-1"

            async def rerank(self, intent, candidates, *, window):
                nonlocal calls
                calls += 1
                raise RerankError("down", code="provider_unavailable")

        wrapped = ResilientReranker(_Flaky(), settings(RERANKER_BREAKER_FAILURES=3))
        for _ in range(5):
            await wrapped.rerank(intent(), [MOLASSES, BASKET], window=30)
        assert calls == 3

    async def test_a_reranker_that_drops_a_product_is_not_trusted(self):
        class _Loses:
            version = "loses-1"

            async def rerank(self, intent, candidates, *, window):
                from app.application.rerank.ireranker import RerankResult

                return RerankResult([candidates[0].product_id], outcome=RERANK_APPLIED)

        wrapped = ResilientReranker(_Loses(), settings())
        result = await wrapped.rerank(intent(), [MOLASSES, BASKET, SUMAC], window=30)
        assert result.outcome == RERANK_UNAVAILABLE
        assert result.product_ids == [MOLASSES.product_id, BASKET.product_id, SUMAC.product_id]

    async def test_a_slow_provider_is_abandoned_at_the_timeout(self):
        import asyncio

        class _Slow:
            version = "slow-1"

            async def rerank(self, intent, candidates, *, window):
                await asyncio.sleep(5)
                raise AssertionError("should have been abandoned")

        wrapped = ResilientReranker(_Slow(), settings(RERANKER_LATE_ANSWER_SECONDS=0.05))
        result = await wrapped.rerank(intent(), [MOLASSES, BASKET], window=30)
        assert result.outcome == RERANK_UNAVAILABLE
        assert result.product_ids == [MOLASSES.product_id, BASKET.product_id]


class _Scripted:
    version = "scripted-1"

    def __init__(self) -> None:
        self.failure: str | None = None

    async def rerank(self, intent, candidates, *, window):
        if self.failure:
            raise RerankError("failed", code=self.failure)
        outcome = RERANK_APPLIED if len(candidates) > 1 else RERANK_SKIPPED
        return RerankResult([c.product_id for c in candidates], outcome=outcome)


class TestWhatIsWorthAnAlert:
    """Discord gets everything logged at WARNING or above."""

    @pytest.fixture
    def alerts(self, caplog):
        caplog.set_level(logging.INFO)
        return lambda: [r.getMessage() for r in caplog.records if r.levelno >= logging.WARNING]

    @pytest.fixture
    def provider(self):
        return _Scripted()

    @pytest.fixture
    def search(self, provider):
        now = 0.0
        wrapped = ResilientReranker(
            provider,
            settings(RERANKER_BREAKER_FAILURES=100, RERANKER_QUOTA_COOLDOWN_SECONDS=1e-9),
            clock=lambda: now,
        )

        async def at(minute: float, failure: str | None = None, goods=(MOLASSES, BASKET)):
            nonlocal now
            now = minute * 60
            provider.failure = failure
            return await wrapped.rerank(intent(), goods, window=30)

        return at

    async def test_a_busy_spell_is_not(self, search, alerts):
        for minute in range(15):
            await search(minute, ERROR_UNAVAILABLE)
            await search(minute, ERROR_RATE_LIMITED)
            await search(minute, ERROR_MALFORMED)
        assert alerts() == []

    async def test_pausing_after_three_failures_is_not(self, provider, alerts):
        wrapped = ResilientReranker(provider, settings())
        provider.failure = ERROR_UNAVAILABLE
        for _ in range(4):
            await wrapped.rerank(intent(), [MOLASSES, BASKET], window=30)
        assert wrapped.is_open
        assert alerts() == []

    async def test_a_provider_that_stays_down_is_once(self, search, alerts):
        for minute in range(0, 60, 5):
            await search(minute, ERROR_UNAVAILABLE)
        assert alerts() == [
            "reranker scripted-1 has not answered for 20 min (5 tries in a row); "
            "searches keep their normal order until it does"
        ]

    async def test_a_few_failures_hours_apart_are_not(self, search, alerts):
        for hour in range(4):
            await search(hour * 60, ERROR_UNAVAILABLE)
        assert alerts() == []

    async def test_one_answer_starts_the_count_again(self, search, alerts):
        for minute in range(0, 60, 2):
            await search(minute, ERROR_UNAVAILABLE if minute % 10 else None)
        assert alerts() == []

    async def test_a_search_with_nothing_to_order_is_no_sign_of_recovery(self, search, alerts):
        for minute in range(0, 30, 2):
            await search(minute, ERROR_UNAVAILABLE)
            await search(minute + 1, goods=[MOLASSES])
        assert len(alerts()) == 1

    @pytest.mark.parametrize(
        ("problem", "message"),
        [
            (ERROR_QUOTA_EXHAUSTED, "used up its allowance"),
            (ERROR_UNAUTHORIZED, "check RERANKER_API_KEY"),
            (ERROR_MODEL_NOT_FOUND, "check RERANKER_MODEL"),
        ],
    )
    async def test_a_problem_only_the_owner_can_fix_is_at_once_and_once(
        self, search, alerts, problem, message
    ):
        await search(0, problem)
        assert len(alerts()) == 1
        assert message in alerts()[0]

        for minute in range(15, 120, 15):
            await search(minute, problem)
        assert len(alerts()) == 1

        await search(120)
        await search(121, problem)
        assert len(alerts()) == 2

    async def test_a_refused_key_is_even_during_an_outage(self, search, alerts):
        for minute in range(0, 30, 5):
            await search(minute, ERROR_UNAVAILABLE)
        await search(31, ERROR_UNAUTHORIZED)
        assert len(alerts()) == 2
        assert "RERANKER_API_KEY" in alerts()[1]

    async def test_a_refused_key_stops_the_calls(self, provider):
        wrapped = ResilientReranker(provider, settings())
        provider.failure = ERROR_UNAUTHORIZED
        await wrapped.rerank(intent(), [MOLASSES, BASKET], window=30)
        assert wrapped.is_open


class TestTheRegistryWiring:
    def test_no_provider_configured_is_the_passthrough(self):
        built = _build_reranker(settings(RERANKER_PROVIDER=""))
        assert isinstance(built, PassthroughReranker)

    def test_a_configured_provider_is_wrapped_in_its_breaker_then_the_cache(self):
        built = _build_reranker(settings(RERANKER_PROVIDER="openrouter"))
        assert isinstance(built, CachedReranker)
        assert isinstance(built._inner, ResilientReranker)
        assert built.version == "openrouter:nvidia/llama-nemotron-rerank-vl-1b-v2:free"

    @pytest.mark.parametrize("ttl", [0, 3600])
    def test_a_search_waits_no_longer_than_the_timeout_with_or_without_a_cache(self, ttl):
        built = _build_reranker(
            settings(
                RERANKER_PROVIDER="openrouter",
                RERANKER_TIMEOUT_SECONDS=0.5,
                SEARCH_RERANK_CACHE_TTL_SECONDS=ttl,
            )
        )
        assert isinstance(built, CachedReranker)
        assert built._wait == 0.5

    @pytest.mark.parametrize("provider", ["gemini", "openrouter", "huggingface"])
    def test_the_call_itself_may_outlast_the_wait(self, provider):
        built = _build_reranker(
            settings(
                RERANKER_PROVIDER=provider,
                RERANKER_TIMEOUT_SECONDS=1,
                RERANKER_LATE_ANSWER_SECONDS=9,
            )
        )
        assert built._inner._timeout == 9
        assert built._inner._inner._client.timeout == httpx.Timeout(9)

    def test_gemini_is_a_known_provider(self):
        built = _build_reranker(
            settings(RERANKER_PROVIDER="gemini", RERANKER_MODEL="gemini-3.5-flash-lite")
        )
        assert built.version == "gemini:gemini-3.5-flash-lite"

    def test_an_unknown_provider_name_fails_loudly_at_boot(self):
        with pytest.raises(ValueError, match="Unknown primary reranker provider"):
            _build_reranker(settings(RERANKER_PROVIDER="openrouterr"))


class TestTheFallbackChain:
    def working(self, name, order):
        class _Works:
            version = name

            async def rerank(self, intent, candidates, *, window):
                from app.application.rerank.ireranker import RerankResult

                return RerankResult(order, outcome=RERANK_APPLIED, version=name)

        return _Works()

    def declining(self, name):
        class _Declines:
            version = name
            calls = 0

            async def rerank(_self, intent, candidates, *, window):
                _self.calls += 1
                return RerankResult(
                    [c.product_id for c in candidates],
                    outcome=RERANK_UNAVAILABLE,
                    version=name,
                )

        return _Declines()

    async def test_the_primary_answers_and_the_fallback_is_never_called(self):
        second = self.declining("second")
        primary = self.working("first", [SUMAC.product_id, MOLASSES.product_id])
        chain = RerankerChain(primary, second)
        result = await chain.rerank(intent(), [MOLASSES, SUMAC], window=30)
        assert result.product_ids == [SUMAC.product_id, MOLASSES.product_id]
        assert second.calls == 0, "a working primary must not spend the fallback's allowance"

    async def test_a_declining_primary_hands_over_to_the_fallback(self):
        chain = RerankerChain(
            self.declining("first"), self.working("second", [SUMAC.product_id, MOLASSES.product_id])
        )
        result = await chain.rerank(intent(), [MOLASSES, SUMAC], window=30)
        assert result.outcome == RERANK_APPLIED
        assert result.product_ids == [SUMAC.product_id, MOLASSES.product_id]

    async def test_both_declining_leaves_the_fused_order_intact(self):
        chain = RerankerChain(self.declining("first"), self.declining("second"))
        result = await chain.rerank(intent(), [MOLASSES, SUMAC], window=30)
        assert result.outcome == RERANK_UNAVAILABLE
        assert result.product_ids == [MOLASSES.product_id, SUMAC.product_id]
        assert result.version == "first+second"

    async def test_a_deliberate_skip_does_not_wake_the_fallback(self):
        second = self.declining("second")
        chain = RerankerChain(PassthroughReranker(), second)
        result = await chain.rerank(intent(), [MOLASSES, SUMAC], window=30)
        assert result.outcome == RERANK_SKIPPED
        assert second.calls == 0

    async def test_each_leg_keeps_its_own_breaker(self):
        built = _build_reranker(
            settings(
                RERANKER_PROVIDER="huggingface",
                RERANKER_MODEL="BAAI/bge-reranker-v2-m3",
                RERANKER_FALLBACK_PROVIDER="openrouter",
                RERANKER_FALLBACK_MODEL="nvidia/llama-nemotron-rerank-vl-1b-v2:free",
            )
        )
        assert isinstance(built, CachedReranker)
        chain = built._inner
        assert isinstance(chain, RerankerChain)
        assert chain._primary._breaker is not chain._fallback._breaker
        assert built.version == (
            "hf:BAAI/bge-reranker-v2-m3+openrouter:nvidia/llama-nemotron-rerank-vl-1b-v2:free"
        )

    async def test_a_fallback_naming_an_unknown_adapter_fails_at_boot(self):
        with pytest.raises(ValueError, match="Unknown fallback reranker provider"):
            _build_reranker(
                settings(RERANKER_PROVIDER="openrouter", RERANKER_FALLBACK_PROVIDER="nope")
            )


class TestExplicitSortsOwnTheOrdering:
    """§7.5: an explicit sort decides the order, so reranking must not touch it."""

    def build(self, sort):
        from contextlib import asynccontextmanager

        from app.application.dtos.search_dto import RetrievalResult
        from app.application.llm.embedding_providers import EmbeddingProviders
        from app.application.search.parser import IntentParser
        from app.application.services.search_service import SearchService
        from app.core.index_state import IndexCoverage
        from app.core.search_aliases import load_aliases
        from app.infrastructure.irepositories.isearch_repository import ISearchRepository

        seen = {"calls": 0}

        class _Counting(IReranker):
            @property
            def version(self):
                return "counting-1"

            async def rerank(self, intent, candidates, *, window):
                seen["calls"] += 1
                return RerankResult(
                    [c.product_id for c in reversed(candidates)], outcome=RERANK_APPLIED
                )

        class _Repo:
            async def retrieve(self, request):
                return RetrievalResult(product_ids=[3, 1, 2], total=3, page=1, page_size=20)

            async def totals_without(self, request, names):
                return {}

            async def rerank_candidates(self, product_ids):
                return [
                    RerankCandidate(product_id=i, document_text=f"doc {i}") for i in product_ids
                ]

        class _Scope:
            def resolve(self, interface):
                assert interface is ISearchRepository
                return _Repo()

        @asynccontextmanager
        async def factory():
            yield _Scope()

        aliases = load_aliases()
        coverage = IndexCoverage()
        coverage.ready = True
        service = SearchService(
            IntentParser(aliases),
            aliases,
            EmbeddingProviders(primary=None),
            _Counting(),
            coverage,
            settings(),
            factory,
        )
        return service, seen

    async def query(self, sort):
        from app.application.dtos.search_dto import ExplicitFilters, SearchQuery

        service, seen = self.build(sort)
        result = await service.search(SearchQuery(q="copper", explicit=ExplicitFilters(sort=sort)))
        return result, seen

    async def test_a_price_sort_owns_the_ordering_but_not_the_membership(self):
        """§7.5 splits the two, and this used to skip the reranker for both.

        The reranker still runs, because §7.5 gives membership to the relevance floor and only
        ordering to the sort — and the floor is computed from rerank scores. Skipping it handed
        a price-sorted shopper every candidate, including the ones relevance had just dropped.
        The reversed order this counting stub returns must not survive into the result.
        """
        result, seen = await self.query("price_desc")
        assert seen["calls"] == 1, "membership still comes from the relevance floor (§7.5)"
        assert result.product_ids == [3, 1, 2], "ordering still comes from the sort (§7.5)"
        assert result.reranked is False, "`reranked` describes the ordering, which was the sort"

    async def test_relevance_still_reranks(self):
        result, seen = await self.query("relevance")
        assert seen["calls"] == 1
        assert result.product_ids == [2, 1, 3]
        assert result.reranked is True
