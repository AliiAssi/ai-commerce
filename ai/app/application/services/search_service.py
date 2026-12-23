from __future__ import annotations

import logging
import time
from collections.abc import Sequence
from dataclasses import replace
from typing import NamedTuple

from app.application.dtos.search_dto import (
    DegradedReason,
    EffectiveFilters,
    InferredName,
    QueryVectorDTO,
    RetrievalRequest,
    RetrievalResult,
    SearchIntent,
    SearchMode,
    SearchQuery,
    SearchResultDTO,
    Understanding,
    Widening,
)
from app.application.iservices.isearch_service import ISearchService
from app.application.llm.embedding_providers import EmbeddingProviders
from app.application.llm.iembedding_client import EmbeddingError
from app.application.rerank.ireranker import (
    RERANK_SKIPPED,
    RERANK_UNAVAILABLE,
    IReranker,
    RerankCandidate,
    RerankResult,
)
from app.application.search.allowance import MinuteAllowance
from app.application.search.parser import IntentParser, resolve_filters
from app.application.search.query_cache import query_cache_key
from app.application.search.relevance import apply_cutoff, resolve_cutoff
from app.application.search.understanding import describe
from app.core.config import Settings
from app.core.container import ScopeFactory, open_scope
from app.core.index_state import IndexCoverage
from app.core.search_aliases import AliasLibrary
from app.infrastructure.irepositories.isearch_repository import ISearchRepository
from app.infrastructure.repositories.search_repository import RANKER_VERSION

logger = logging.getLogger(__name__)


class _QueryEmbedding(NamedTuple):
    vector: QueryVectorDTO | None
    failed: bool
    cache_key: str | None = None
    skipped: bool = False


class _Plan(NamedTuple):
    intent: SearchIntent
    filters: EffectiveFilters
    understanding: Understanding


_WIDENABLE: tuple[InferredName, ...] = ("origin", "max_price", "min_price", "in_stock_only")


class SearchService(ISearchService):
    def __init__(
        self,
        parser: IntentParser,
        aliases: AliasLibrary,
        providers: EmbeddingProviders,
        reranker: IReranker,
        coverage: IndexCoverage,
        settings: Settings,
        scope_factory: ScopeFactory = open_scope,
    ) -> None:
        self._parser = parser
        self._aliases = aliases
        self._providers = providers
        self._reranker = reranker
        self._coverage = coverage
        self._settings = settings
        self._scope_factory = scope_factory
        self._suggest_allowance = MinuteAllowance(settings.SEARCH_SUGGEST_EMBEDS_PER_MINUTE)

    @property
    def _judges_relevance(self) -> bool:
        return bool(self._settings.RERANKER_PROVIDER)

    def interpret(self, query: SearchQuery) -> Understanding:
        return describe(
            self._parser.parse(query.q),
            self._aliases,
            explicit=query.explicit,
            ignore_inferred=query.ignore_inferred,
        )

    async def suggest(self, query: SearchQuery) -> SearchResultDTO:
        started = time.perf_counter()
        intent, filters, understanding = self._plan(query)
        embedding = await self._query_vector(intent, allowance=self._suggest_allowance)

        async with self._scope_factory() as scope:
            repository = scope.resolve(ISearchRepository)
            request = RetrievalRequest.of(
                intent,
                filters,
                page=query.page,
                page_size=query.page_size,
                query_vector=embedding.vector,
            )
            result = await repository.retrieve(request)
            widening = await self._widening(repository, request, result, intent)
            await self._remember(repository, embedding, intent)

        mode, degraded_reason = self._classify(
            intent,
            result,
            embedding_failed=embedding.failed,
            reranked=False,
            rerank_outcome=RERANK_SKIPPED,
        )
        if embedding.skipped:
            degraded_reason = None
        logger.info(
            "suggest q=%r mode=%s total=%d in %.0fms",
            intent.original_query,
            mode,
            result.total,
            (time.perf_counter() - started) * 1000,
        )
        return self._answer(
            intent,
            filters,
            understanding,
            result,
            mode=mode,
            degraded_reason=degraded_reason,
            widening=widening,
            total_is_exact=result.filters_only or not self._judges_relevance,
        )

    def _plan(self, query: SearchQuery) -> _Plan:
        parsed = self._parser.parse(query.q)
        filters = resolve_filters(
            parsed,
            self._aliases,
            explicit=query.explicit,
            ignore_inferred=query.ignore_inferred,
        )
        understanding = describe(
            parsed,
            self._aliases,
            explicit=query.explicit,
            ignore_inferred=query.ignore_inferred,
        )
        return _Plan(self._parser.focus(parsed, filters), filters, understanding)

    async def _remember(
        self, repository: ISearchRepository, embedding: _QueryEmbedding, intent: SearchIntent
    ) -> None:
        if embedding.cache_key is None or embedding.vector is None:
            return
        await repository.store_query_vector(
            embedding.cache_key,
            embedding.vector,
            language=intent.language,
            ttl_seconds=self._settings.SEARCH_QUERY_CACHE_TTL_SECONDS,
        )

    async def _widening(
        self,
        repository: ISearchRepository,
        request: RetrievalRequest,
        result: RetrievalResult,
        intent: SearchIntent,
    ) -> Widening | None:
        """The one condition whose removal would add the most products, when few were found."""
        unmatched = result.filters_only and bool(intent.leftover)
        if result.total >= self._settings.SEARCH_WIDEN_BELOW or intent.wants_gift:
            return None
        if unmatched and result.total:
            return None

        names = list(_WIDENABLE)
        if result.filters_only and not intent.leftover:
            request = request.model_copy(update={"semantic_text": ""})
            if not result.total:
                names.append("category")

        totals = await repository.totals_without(request, names)
        best = max(names, key=lambda name: totals.get(name, 0))
        extra = totals.get(best, 0) - result.total
        if extra <= 0:
            return None
        return Widening(name=best, extra=None if self._judges_relevance else extra)

    async def search(self, query: SearchQuery) -> SearchResultDTO:
        started = time.perf_counter()
        intent, filters, understanding = self._plan(query)
        logger.debug(
            "parse q=%r language=%s semantic=%r filters=%s sort=%s",
            intent.original_query,
            intent.language,
            intent.semantic_text,
            filters.model_dump(exclude={"inferred_filters", "ignored_inferred"}, exclude_none=True),
            filters.sort,
        )

        embed_started = time.perf_counter()
        embedding = await self._query_vector(intent)
        embed_ms = (time.perf_counter() - embed_started) * 1000

        retrieve_started = time.perf_counter()
        async with self._scope_factory() as scope:
            repository = scope.resolve(ISearchRepository)
            request = RetrievalRequest.of(
                intent,
                filters,
                page=query.page,
                page_size=query.page_size,
                query_vector=embedding.vector,
            )
            result = await repository.retrieve(request)
            candidates = (
                []
                if result.filters_only
                else await repository.rerank_candidates(result.product_ids)
            )
            retrieve_ms = (time.perf_counter() - retrieve_started) * 1000
            widening = (
                await self._widening(repository, request, result, intent)
                if query.page == 1
                else None
            )
            await self._remember(repository, embedding, intent)

        logger.info(
            "search retrieve q=%r legs sem=%d lex=%d trg=%d total=%d in %.0fms",
            intent.original_query,
            result.semantic_hits,
            result.lexical_hits,
            result.trigram_hits,
            result.total,
            retrieve_ms,
        )

        rerank = await self._rerank(intent, result, candidates)
        cutoff = resolve_cutoff(
            intent.language,
            floor_en=self._settings.RERANK_MIN_SCORE,
            floor_ar=self._settings.RERANK_MIN_SCORE_AR,
            gap_ratio=self._settings.RERANK_GAP_RATIO,
            max_results=query.page_size,
        )
        outcome = apply_cutoff(rerank.product_ids, rerank.scores, cutoff)
        ordered_by_relevance = filters.sort == "relevance"
        if not ordered_by_relevance:
            kept = set(outcome.product_ids)
            outcome = replace(outcome, product_ids=[p for p in result.product_ids if p in kept])

        total = result.total
        if outcome.dropped:
            total = (result.page - 1) * result.page_size + len(outcome.product_ids)
            logger.info(
                "relevance cutoff q=%r language=%s floor=%.3f gap=%.2f kept=%d dropped=%d at=%s",
                intent.original_query,
                intent.language,
                cutoff.floor,
                cutoff.gap_ratio,
                len(outcome.product_ids),
                outcome.dropped,
                outcome.reason,
            )
        reranked = rerank.applied and ordered_by_relevance

        mode, degraded_reason = self._classify(
            intent,
            result,
            embedding_failed=embedding.failed,
            reranked=reranked,
            rerank_outcome=rerank.outcome,
        )
        logger.info(
            "search done q=%r mode=%s degraded=%s returned=%d "
            "timings embed=%.0fms retrieve=%.0fms total=%.0fms",
            intent.original_query,
            mode,
            degraded_reason or "no",
            len(outcome.product_ids),
            embed_ms,
            retrieve_ms,
            (time.perf_counter() - started) * 1000,
        )
        return self._answer(
            intent,
            filters,
            understanding,
            result,
            product_ids=outcome.product_ids,
            total=total,
            mode=mode,
            reranked=reranked,
            degraded_reason=degraded_reason,
            widening=None if outcome.dropped else widening,
        )

    async def _rerank(
        self,
        intent: SearchIntent,
        result: RetrievalResult,
        candidates: Sequence[RerankCandidate],
    ) -> RerankResult:
        before = result.product_ids
        if result.filters_only:
            return RerankResult(before, outcome=RERANK_SKIPPED)
        if len(candidates) != len(before):
            logger.info(
                "rerank skipped q=%r reason=missing_documents (%d of %d have text)",
                intent.original_query,
                len(candidates),
                len(before),
            )
            return RerankResult(before, outcome=RERANK_SKIPPED)

        started = time.perf_counter()
        rerank = await self._reranker.rerank(
            intent, candidates, window=self._settings.RERANKER_TOP_K
        )
        moved = sum(1 for a, b in zip(before, rerank.product_ids, strict=False) if a != b)
        logger.info(
            "rerank q=%r outcome=%s version=%s candidates=%d moved=%d in %.0fms",
            intent.original_query,
            rerank.outcome,
            rerank.version,
            len(candidates),
            moved,
            (time.perf_counter() - started) * 1000,
        )
        if moved:
            logger.debug("rerank order %s -> %s", before[:8], rerank.product_ids[:8])
        return rerank

    @staticmethod
    def _answer(
        intent: SearchIntent,
        filters: EffectiveFilters,
        understanding: Understanding,
        result: RetrievalResult,
        *,
        mode: SearchMode,
        degraded_reason: DegradedReason | None,
        widening: Widening | None,
        product_ids: list[int] | None = None,
        total: int | None = None,
        reranked: bool = False,
        total_is_exact: bool = True,
    ) -> SearchResultDTO:
        return SearchResultDTO(
            product_ids=result.product_ids if product_ids is None else product_ids,
            total=result.total if total is None else total,
            page=result.page,
            page_size=result.page_size,
            query=intent.original_query,
            language=intent.language,
            mode=mode,
            reranked=reranked,
            effective_sort=filters.sort,
            inferred_filters=filters.inferred_filters,
            ignored_inferred=list(filters.ignored_inferred),
            unmatched=intent.leftover if result.filters_only and intent.semantic_text else "",
            understanding=understanding,
            widening=widening,
            total_is_exact=total_is_exact,
            degraded=degraded_reason is not None,
            degraded_reason=degraded_reason,
            parser_version=intent.parser_version,
            lexicon_version=intent.lexicon_version,
            ranker_version=RANKER_VERSION,
        )

    async def _query_vector(
        self, intent: SearchIntent, *, allowance: MinuteAllowance | None = None
    ) -> _QueryEmbedding:
        if not self._settings.SMART_SEARCH_ENABLED or not intent.semantic_text:
            return _QueryEmbedding(None, False)
        if not self._providers.any_configured:
            return _QueryEmbedding(None, False)

        slot = self._providers.configured[0]
        model = self._providers.model(slot)
        dimensions = self._providers.dimensions(slot)
        if not model or not dimensions:
            return _QueryEmbedding(None, False)

        key = query_cache_key(
            semantic_text=intent.semantic_text,
            language=intent.language,
            embedding_model=model,
            dimensions=dimensions,
        )
        async with self._scope_factory() as scope:
            cached = await scope.resolve(ISearchRepository).cached_query_vector(key)
        if cached is not None:
            logger.info(
                "embedding CACHE HIT q=%r model=%s dims=%d key=%s",
                intent.original_query,
                cached.embedding_model,
                cached.dimensions,
                key[:12],
            )
            return _QueryEmbedding(cached.model_copy(update={"slot": slot}), False)

        if allowance is not None and not allowance.spend():
            return _QueryEmbedding(None, False, skipped=True)

        call_started = time.perf_counter()
        try:
            batch, used_slot = await self._providers.embed_query(intent.semantic_text)
        except EmbeddingError as exc:
            logger.warning(
                "embedding FAILED q=%r code=%s retryable=%s in %.0fms; serving lexical results",
                intent.original_query,
                exc.code,
                exc.retryable,
                (time.perf_counter() - call_started) * 1000,
            )
            return _QueryEmbedding(None, True)

        logger.info(
            "embedding CACHE MISS q=%r provider=%s model=%s dims=%d in %.0fms",
            intent.original_query,
            used_slot,
            batch.model,
            batch.dimensions,
            (time.perf_counter() - call_started) * 1000,
        )
        logger.debug(
            "embedding vector head=%s key=%s",
            [round(v, 4) for v in batch.vectors[0][:6]],
            key[:12],
        )

        vector = QueryVectorDTO(
            values=batch.vectors[0],
            slot=used_slot,
            embedding_model=batch.model,
            dimensions=batch.dimensions,
        )
        return _QueryEmbedding(vector, False, cache_key=key if used_slot == slot else None)

    def _classify(
        self,
        intent: SearchIntent,
        result: RetrievalResult,
        *,
        embedding_failed: bool,
        reranked: bool,
        rerank_outcome: str,
    ) -> tuple[SearchMode, DegradedReason | None]:
        if not intent.normalized_query:
            return "browse", None
        if not intent.semantic_text:
            return "filters_only", None
        if not self._settings.SMART_SEARCH_ENABLED:
            return "lexical", "feature_disabled"
        if embedding_failed:
            return "lexical", "embedding_unavailable"
        if not result.semantic_used:
            return "lexical", "index_incomplete"
        if result.filters_only:
            return "filters_only", None
        if reranked:
            return "hybrid_reranked", None
        return "hybrid", ("reranker_unavailable" if rerank_outcome == RERANK_UNAVAILABLE else None)
