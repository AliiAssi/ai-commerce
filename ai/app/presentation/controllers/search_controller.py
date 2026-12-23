from __future__ import annotations

from fastapi import APIRouter, Depends

from app.application.dtos.search_dto import Understanding
from app.application.iservices.isearch_service import ISearchService
from app.core.auth import require_internal_key
from app.core.container import container
from app.presentation.schemas.search_schemas import SearchRequest, SearchResponse

router = APIRouter(dependencies=[Depends(require_internal_key)])


@router.post("/search", response_model=SearchResponse)
async def search(body: SearchRequest) -> SearchResponse:
    service = container.resolve(ISearchService)
    return SearchResponse.from_dto(await service.search(body.to_query()))


@router.post("/search/suggest", response_model=SearchResponse)
async def suggest(body: SearchRequest) -> SearchResponse:
    service = container.resolve(ISearchService)
    return SearchResponse.from_dto(await service.suggest(body.to_query()))


@router.post("/search/interpret", response_model=Understanding)
async def interpret(body: SearchRequest) -> Understanding:
    return container.resolve(ISearchService).interpret(body.to_query())
