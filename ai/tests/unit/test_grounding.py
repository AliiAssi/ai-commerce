from __future__ import annotations

import pytest

from app.application.chat.grounding import states_store_facts

ASK = "Recommend a gift under $50"


@pytest.mark.parametrize(
    "text",
    [
        "**Wild Mountain Za'atar** - $22.00 - A blend",
        "It costs 22 USD.",
        "السعر 22 دولار",
        "The [honey](product:11) again.",
        "See [order #4](order:4).",
    ],
)
def test_prices_and_refs_are_store_facts(text: str) -> None:
    assert states_store_facts(text, ASK)


@pytest.mark.parametrize(
    "text",
    [
        "Hello! How can I help?",
        "Let me look for gifts under $50.",
        "Let me look for gifts under $5",
        "I do not have information about shipping.",
        "Which product: oil or soap?",
    ],
)
def test_small_talk_and_the_shoppers_own_budget_are_not(text: str) -> None:
    assert not states_store_facts(text, ASK)
