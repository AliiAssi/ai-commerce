from __future__ import annotations

import json
import logging
import time
from collections.abc import Sequence

import httpx

from app.application.dtos.search_dto import SearchIntent
from app.application.rerank.ireranker import (
    ERROR_MALFORMED,
    RerankCandidate,
    RerankError,
    ScoringReranker,
    classify_http_error,
)
from app.core.config import Settings
from app.core.prompts import PromptLibrary

logger = logging.getLogger(__name__)

_TOP_SCORE = 10


class GeminiReranker(ScoringReranker):
    def __init__(
        self,
        settings: Settings,
        prompts: PromptLibrary,
        client: httpx.AsyncClient | None = None,
    ) -> None:
        self._model = settings.RERANKER_MODEL
        self._instructions = prompts.render("search.judge", store_name=settings.STORE_NAME)
        self._client = client or httpx.AsyncClient(
            base_url=settings.RERANKER_HOST or "https://generativelanguage.googleapis.com",
            headers={"x-goog-api-key": settings.RERANKER_API_KEY},
            timeout=httpx.Timeout(settings.RERANKER_LATE_ANSWER_SECONDS),
        )

    @property
    def version(self) -> str:
        return f"gemini:{self._model}"

    async def score(
        self, intent: SearchIntent, candidates: Sequence[RerankCandidate]
    ) -> Sequence[float]:
        started = time.perf_counter()
        try:
            response = await self._client.post(
                f"/v1beta/models/{self._model}:generateContent",
                json=self._request(intent, candidates),
            )
            response.raise_for_status()
            payload = response.json()
        except httpx.HTTPStatusError as exc:
            raise RerankError(
                f"rerank request failed ({exc.__class__.__name__})",
                code=classify_http_error(exc, exc.response.text),
            ) from exc
        except httpx.HTTPError as exc:
            raise RerankError(
                f"rerank request failed ({exc.__class__.__name__})",
                code=classify_http_error(exc),
            ) from exc

        try:
            parts = payload["candidates"][0]["content"]["parts"]
            ratings = json.loads("".join(part.get("text", "") for part in parts))
            scores = [min(max(int(rating), 0), _TOP_SCORE) / _TOP_SCORE for rating in ratings]
        except (KeyError, IndexError, TypeError, ValueError) as exc:
            raise RerankError(
                "rerank response was not in the expected shape", code=ERROR_MALFORMED
            ) from exc
        if len(scores) != len(candidates):
            raise RerankError(
                f"expected {len(candidates)} scores, received {len(scores)}", code=ERROR_MALFORMED
            )

        logger.info(
            "rerank provider=gemini model=%s candidates=%d tokens=%s in %.0fms",
            self._model,
            len(candidates),
            (payload.get("usageMetadata") or {}).get("totalTokenCount"),
            (time.perf_counter() - started) * 1000,
        )
        return scores

    def _request(
        self, intent: SearchIntent, candidates: Sequence[RerankCandidate]
    ) -> dict[str, object]:
        products = "\n\n".join(
            f"{number}. {candidate.document_text}"
            for number, candidate in enumerate(candidates, start=1)
        )
        query = intent.semantic_text or intent.normalized_query
        return {
            "systemInstruction": {"parts": [{"text": self._instructions}]},
            "contents": [
                {"role": "user", "parts": [{"text": f"Search: {query}\n\nProducts:\n{products}"}]}
            ],
            "generationConfig": {
                "temperature": 0,
                "thinkingConfig": {"thinkingLevel": "minimal"},
                "responseMimeType": "application/json",
                "responseSchema": {
                    "type": "ARRAY",
                    "items": {"type": "INTEGER"},
                    "minItems": len(candidates),
                    "maxItems": len(candidates),
                },
            },
        }
