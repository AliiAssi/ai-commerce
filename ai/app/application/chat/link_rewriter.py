from __future__ import annotations

import re
from collections.abc import Callable, Mapping

from app.core.links import leading_ref

_MAX_HOLD = 300
_START = re.compile(r"!?\[|!$|\*\*|\*$|\(|\b(?=[pcos])")
_LINK = re.compile(r"(!?)\[([^\[\]\n]*)\]\(([^()\s]*)\)")
_PARTIAL = re.compile(r"!?\[[^\[\]\n]*(?:\](?:\([^()\s]*)?)?")
_KINDS = ("product:", "category:", "order:", "search:")
_CLOSERS = {"[": "]", "(": ")"}
_BOLD = re.compile(r"\*\*([^*\n]+)\*\*")
_TYPOGRAPHY = str.maketrans(
    {"\u2018": "'", "\u2019": "'", "\u2010": "-", "\u2011": "-", "\u00a0": " ", "\u202f": " "}
)


def _bare_ref(text: str) -> tuple[str, int, bool]:
    closer = _CLOSERS.get(text[0], "")
    ref = leading_ref(text[len(closer) :])
    end = len(closer) + len(ref)
    if not ref or not text.startswith(closer, end):
        return "", 0, False
    return ref, end + len(closer), bool(closer)


def _may_be_ref(text: str) -> bool:
    body = text[1:] if text[0] in _CLOSERS else text
    return any(kind.startswith(body) for kind in _KINDS) or leading_ref(body) == body


def _key(name: str) -> str:
    return name.translate(_TYPOGRAPHY).casefold()


class LinkRewriter:
    def __init__(
        self, resolve: Callable[[str], str | None], names: Mapping[str, str] | None = None
    ) -> None:
        self._resolve = resolve
        self._names = names or {}
        self._refs = {_key(name): ref for ref, name in self._names.items() if name}
        self._linked: set[str] = set()
        self._pending = ""
        self._canonical: list[str] = []

    @property
    def canonical(self) -> str:
        return "".join(self._canonical)

    def feed(self, text: str) -> str:
        self._pending += text
        return self._drain(final=False)

    def flush(self) -> str:
        return self._drain(final=True)

    def _drain(self, *, final: bool) -> str:
        display: list[str] = []

        def emit(shown: str, kept: str | None = None) -> None:
            display.append(shown)
            self._canonical.append(shown if kept is None else kept)

        def link(label: str, ref: str, wrap: str = "") -> bool:
            href = self._resolve(ref)
            if not href:
                return False
            self._linked.add(ref)
            emit(f"{wrap}[{label}]({href}){wrap}", f"{wrap}[{label}]({ref}){wrap}")
            return True

        buffer = self._pending
        while buffer:
            start = _START.search(buffer)
            if start is None:
                emit(buffer)
                buffer = ""
                break

            emit(buffer[: start.start()])
            buffer = buffer[start.start() :]

            if match := _LINK.match(buffer):
                image, label, target = match.groups()
                if image or not link(label, target):
                    emit(label)
                buffer = buffer[match.end() :]
                continue

            if (match := _BOLD.match(buffer)) and (ref := self._refs.get(_key(match[1]))):
                if not link(match[1], ref, wrap="**"):
                    emit(match[0])
                buffer = buffer[match.end() :]
                continue

            if not final and len(buffer) < _MAX_HOLD and self._may_complete(buffer):
                break

            ref, end, wrapped = _bare_ref(buffer)
            if ref and (wrapped or ref in self._names):
                name = self._names.get(ref)
                if name and ref not in self._linked:
                    link(name, ref)
                buffer = buffer[end:]
                continue

            literal = 2 if buffer.startswith(("![", "**")) else 1
            emit(buffer[:literal])
            buffer = buffer[literal:]

        self._pending = buffer
        return "".join(display)

    def _may_complete(self, buffer: str) -> bool:
        if not buffer.startswith("*"):
            return buffer == "!" or _PARTIAL.fullmatch(buffer) is not None or _may_be_ref(buffer)
        if buffer in ("*", "**"):
            return bool(self._refs)
        name = _key(buffer[2:])
        return any(f"{known}**".startswith(name) for known in self._refs)
