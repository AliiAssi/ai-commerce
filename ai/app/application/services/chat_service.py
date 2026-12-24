from __future__ import annotations

import json
import logging
import uuid
from collections.abc import AsyncIterator
from contextlib import aclosing

from app.application.chat.grounding import states_store_facts
from app.application.chat.link_rewriter import LinkRewriter
from app.application.chat.turn_references import TurnReferences
from app.application.dtos.chat_dto import ChatMessageDTO, ChatSessionDTO, ChatStreamEventDTO
from app.application.dtos.tool_dto import ToolContext
from app.application.events.bus import EventBus
from app.application.events.definitions import ChatTurnCompleted
from app.application.iservices.ichat_service import IChatService
from app.application.llm.illm_client import ILLMClient
from app.application.llm.llm_dtos import LLMMessageDTO, LLMToolCallDTO
from app.application.tools.registry import ScopeFactory, ToolRegistry
from app.core.config import Settings
from app.core.container import open_scope
from app.core.exceptions import (
    AgentLoopLimitError,
    LLMUnavailableError,
    SessionNotFoundError,
    ToolExecutionError,
)
from app.core.links import linked_product_ids
from app.core.prompts import PromptLibrary
from app.infrastructure.irepositories.ichat_repository import IChatRepository
from app.infrastructure.irepositories.iproduct_read_repository import IProductReadRepository

logger = logging.getLogger(__name__)


class _SessionFull(Exception):
    pass


def _same_identity(a: str | None, b: str | None) -> bool:
    return (a.strip().lower() if a else None) == (b.strip().lower() if b else None)


class ChatService(IChatService):
    def __init__(
        self,
        llm: ILLMClient,
        registry: ToolRegistry,
        prompts: PromptLibrary,
        settings: Settings,
        events: EventBus,
        scope_factory: ScopeFactory = open_scope,
    ) -> None:
        self._llm = llm
        self._registry = registry
        self._prompts = prompts
        self._settings = settings
        self._events = events
        self._scope_factory = scope_factory

    async def resolve_session(
        self, session_id: uuid.UUID | None, user_email: str | None
    ) -> ChatSessionDTO:
        async with self._scope_factory() as scope:
            repo = scope.resolve(IChatRepository)
            if session_id is None:
                return await repo.create_session(user_email)
            existing = await repo.get_session(session_id)
            if existing is None:
                raise SessionNotFoundError(f"no chat session {session_id}")
            if not _same_identity(existing.user_email, user_email):
                return await repo.create_session(user_email)
            return existing

    async def stream_reply(
        self, session: ChatSessionDTO, message: str
    ) -> AsyncIterator[ChatStreamEventDTO]:
        try:
            history = await self._load_history(session.id)
        except _SessionFull:
            yield ChatStreamEventDTO(
                type="error", message=self._prompts.render("chat.session_limit_reply")
            )
            return

        context = ToolContext(source="chat", user_email=session.user_email)
        llm_messages = self._initial_messages(history, message)
        tools = self._registry.chat_tools()

        answer = ""
        calls_made: list[dict] = []
        prompt_tokens = 0
        completion_tokens = 0
        references = TurnReferences()
        references.collect(await self._recall_products(history))
        reminded = False

        try:
            for _ in range(self._settings.MAX_TOOL_ITERATIONS + 1):
                text_parts: list[str] = []
                tool_calls: list[LLMToolCallDTO] = []
                held: list[str] = []
                ungrounded = False
                rewriter = LinkRewriter(references.resolve, references.names)
                stream = self._llm.stream(
                    llm_messages, tools, require_tool=reminded and not calls_made
                )
                async with aclosing(stream):
                    async for event in stream:
                        if event.type == "token" and event.text:
                            text_parts.append(event.text)
                            shown = rewriter.feed(event.text)
                            if not calls_made:
                                held.append(shown)
                                if states_store_facts("".join(text_parts), message):
                                    ungrounded = True
                                    break
                            elif shown:
                                yield ChatStreamEventDTO(type="token", text=shown)
                        elif event.type == "tool_call" and event.tool_call:
                            tool_calls.append(event.tool_call)
                        elif event.type == "done" and event.usage:
                            prompt_tokens += event.usage.prompt_tokens
                            completion_tokens += event.usage.completion_tokens

                if ungrounded:
                    if reminded:
                        raise AgentLoopLimitError("quoted store facts without calling a tool")
                    logger.info("reply quoted store facts without a tool call; asking again")
                    reminded = True
                    llm_messages.append(
                        LLMMessageDTO(
                            role="system", content=self._prompts.render("chat.tool_reminder")
                        )
                    )
                    continue

                for shown in filter(None, held):
                    yield ChatStreamEventDTO(type="token", text=shown)
                if shown := rewriter.flush():
                    yield ChatStreamEventDTO(type="token", text=shown)

                if not tool_calls:
                    answer = rewriter.canonical
                    break

                llm_messages.append(
                    LLMMessageDTO(
                        role="assistant", content="".join(text_parts), tool_calls=tool_calls
                    )
                )
                for call in tool_calls:
                    calls_made.append({"name": call.name, "arguments": call.arguments})
                    yield ChatStreamEventDTO(type="tool", name=call.name)
                    result = await self._execute_tool(call, context)
                    references.collect(result)
                    llm_messages.append(
                        LLMMessageDTO(
                            role="tool",
                            content=json.dumps(result),
                            tool_name=call.name,
                            tool_call_id=call.id,
                        )
                    )
            else:
                raise AgentLoopLimitError("exceeded MAX_TOOL_ITERATIONS")
        except LLMUnavailableError as exc:
            if exc.quota_exhausted:
                logger.error("LLM usage quota exhausted: %s", exc)
                key = "errors.llm_quota_exhausted"
            else:
                logger.error("LLM unavailable: %s", exc)
                key = "errors.llm_unavailable"
            yield ChatStreamEventDTO(type="error", message=self._prompts.render(key))
            return
        except AgentLoopLimitError:
            yield ChatStreamEventDTO(
                type="error", message=self._prompts.render("errors.tool_loop_limit")
            )
            return

        if not answer.strip():
            answer = self._prompts.render("errors.empty_reply")
            yield ChatStreamEventDTO(type="token", text=answer)

        cards = references.cards(self._settings.MAX_PRODUCT_CARDS)
        if cards:
            yield ChatStreamEventDTO(
                type="products", products=cards, more=references.more(len(cards))
            )

        await self._persist(session.id, message, answer, calls_made)
        self._events.publish(
            ChatTurnCompleted(str(session.id), len(calls_made), prompt_tokens, completion_tokens)
        )
        yield ChatStreamEventDTO(type="done", session_id=session.id)

    async def _load_history(self, session_id: uuid.UUID) -> list[ChatMessageDTO]:
        async with self._scope_factory() as scope:
            repo = scope.resolve(IChatRepository)
            if await repo.count_messages(session_id) >= self._settings.MAX_MESSAGES_PER_SESSION:
                raise _SessionFull
            return await repo.list_messages(session_id)

    async def _recall_products(self, history: list[ChatMessageDTO]) -> list[dict]:
        ids = {
            product_id
            for stored in history
            if stored.role == "assistant"
            for product_id in linked_product_ids(stored.content)
        }
        if not ids:
            return []
        async with self._scope_factory() as scope:
            products = await scope.resolve(IProductReadRepository).by_ids(sorted(ids))
        return [product.model_dump(mode="json") for product in products]

    def _initial_messages(self, history: list[ChatMessageDTO], message: str) -> list[LLMMessageDTO]:
        messages = [
            LLMMessageDTO(
                role="system",
                content=self._prompts.render("chat.system", store_name=self._settings.STORE_NAME),
            )
        ]
        for stored in history:
            if (
                stored.role == "assistant"
                and not stored.tool_calls
                and states_store_facts(stored.content, messages[-1].content)
            ):
                messages.pop()
                continue
            messages.append(LLMMessageDTO(role=stored.role, content=stored.content))
        messages.append(LLMMessageDTO(role="user", content=message))
        return messages

    async def _execute_tool(self, call: LLMToolCallDTO, context: ToolContext) -> dict:
        try:
            return await self._registry.execute(call.name, call.arguments, context)
        except ToolExecutionError as exc:
            return {"error": exc.message}

    async def _persist(
        self, session_id: uuid.UUID, user_message: str, answer: str, calls_made: list[dict]
    ) -> None:
        async with self._scope_factory() as scope:
            repo = scope.resolve(IChatRepository)
            await repo.append_messages(
                session_id,
                [
                    ChatMessageDTO(role="user", content=user_message),
                    ChatMessageDTO(role="assistant", content=answer, tool_calls=calls_made or None),
                ],
            )
