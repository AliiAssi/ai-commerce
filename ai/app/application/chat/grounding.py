from __future__ import annotations

import re

_NUMBER = r"\d+(?:[.,]\d+)?"
_AMOUNT = re.compile(
    rf"\$\s?(?P<after>{_NUMBER})|(?P<before>{_NUMBER})\s?(?:\$|USD|دولار)", re.IGNORECASE
)
_REF = re.compile(r"\b(?:product|category|order):[A-Za-z0-9]")


def states_store_facts(text: str, message: str) -> bool:
    if _REF.search(text):
        return True
    asked = re.findall(_NUMBER, message)
    amounts = (match["after"] or match["before"] for match in _AMOUNT.finditer(text))
    return any(not any(number.startswith(amount) for number in asked) for amount in amounts)
