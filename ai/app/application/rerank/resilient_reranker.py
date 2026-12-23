from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import Callable, Sequence

from app.application.dtos.search_dto import SearchIntent
from app.application.llm.resilient_embedding_client import CircuitBreaker
from app.application.rerank.ireranker import (
    ERROR_MODEL_NOT_FOUND,
    ERROR_QUOTA_EXHAUSTED,
    ERROR_UNAUTHORIZED,
    ERROR_UNAVAILABLE,
    RERANK_SKIPPED,
    RERANK_UNAVAILABLE,
    IReranker,
    RerankCandidate,
    RerankError,
    RerankResult,
)
from app.core.config import Settings

logger = logging.getLogger(__name__)

_NEEDS_THE_OWNER = {
    ERROR_QUOTA_EXHAUSTED: (
        logging.WARNING,
        "reranker %s has used up its allowance; searches keep their normal order until it renews",
    ),
    ERROR_UNAUTHORIZED: (
        logging.ERROR,
        "reranker %s had its key refused; check RERANKER_API_KEY",
    ),
    ERROR_MODEL_NOT_FOUND: (
        logging.ERROR,
        "reranker %s is not served by its provider (404); check RERANKER_MODEL",
    ),
}


class ResilientReranker(IReranker):
    def __init__(
        self,
        inner: IReranker,
        settings: Settings,
        *,
        name: str = "",
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._inner = inner
        self._timeout = settings.RERANKER_LATE_ANSWER_SECONDS
        self._quota_cooldown = settings.RERANKER_QUOTA_COOLDOWN_SECONDS
        self._outage_failures = settings.RERANKER_OUTAGE_FAILURES
        self._outage_seconds = settings.RERANKER_OUTAGE_SECONDS
        self._clock = clock
        self._breaker = CircuitBreaker(
            threshold=settings.RERANKER_BREAKER_FAILURES,
            reset_seconds=settings.RERANKER_BREAKER_RESET_SECONDS,
            name=name or inner.version,
            kind="reranker",
            opened_level=logging.INFO,
        )
        self._failures = 0
        self._failing_since: float | None = None
        self._reported: set[str] = set()

    @property
    def version(self) -> str:
        return self._inner.version

    @property
    def is_open(self) -> bool:
        return self._breaker.is_open

    async def rerank(
        self, intent: SearchIntent, candidates: Sequence[RerankCandidate], *, window: int
    ) -> RerankResult:
        fallback = [candidate.product_id for candidate in candidates]

        if self._breaker.is_open:
            logger.info("rerank refused: circuit open for %s (no provider call made)", self.version)
            return RerankResult(fallback, outcome=RERANK_UNAVAILABLE, version=self.version)

        try:
            async with asyncio.timeout(self._timeout):
                result = await self._inner.rerank(intent, candidates, window=window)
        except TimeoutError:
            self._record_failure(ERROR_UNAVAILABLE, f"no answer in {self._timeout:.0f}s")
            return RerankResult(fallback, outcome=RERANK_UNAVAILABLE, version=self.version)
        except RerankError as exc:
            self._record_failure(exc.code, exc.code)
            return RerankResult(fallback, outcome=RERANK_UNAVAILABLE, version=self.version)

        if result.outcome == RERANK_SKIPPED:
            return result

        self._record_success()
        logger.debug("rerank ok via %s outcome=%s", self.version, result.outcome)
        if len(result.product_ids) != len(fallback):
            logger.warning(
                "reranker %s returned %d of %d candidates; keeping the fused order",
                self.version,
                len(result.product_ids),
                len(fallback),
            )
            return RerankResult(fallback, outcome=RERANK_UNAVAILABLE, version=self.version)
        return result

    def _record_success(self) -> None:
        self._breaker.record_success()
        self._failures = 0
        self._failing_since = None
        self._reported.clear()

    def _record_failure(self, code: str, detail: str) -> None:
        now = self._clock()
        self._failures += 1
        if self._failing_since is None:
            self._failing_since = now
        logger.info("reranker %s failed (%s)", self.version, detail)

        if code in _NEEDS_THE_OWNER:
            self._breaker.open_for(self._quota_cooldown)
            level, message = _NEEDS_THE_OWNER[code]
            self._report(code, level, message, self.version)
            return

        self._breaker.record_failure()
        silent_seconds = now - self._failing_since
        if self._failures >= self._outage_failures and silent_seconds >= self._outage_seconds:
            self._report(
                ERROR_UNAVAILABLE,
                logging.WARNING,
                "reranker %s has not answered for %.0f min (%d tries in a row); "
                "searches keep their normal order until it does",
                self.version,
                silent_seconds / 60,
                self._failures,
            )

    def _report(self, problem: str, level: int, message: str, *args: object) -> None:
        if problem in self._reported:
            return
        self._reported.add(problem)
        logger.log(level, message, *args)
