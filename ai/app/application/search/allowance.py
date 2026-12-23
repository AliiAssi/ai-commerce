from __future__ import annotations

import time
from collections import deque
from collections.abc import Callable


class MinuteAllowance:
    def __init__(self, per_minute: int, clock: Callable[[], float] = time.monotonic) -> None:
        self._per_minute = per_minute
        self._clock = clock
        self._spent: deque[float] = deque()

    def spend(self) -> bool:
        now = self._clock()
        while self._spent and now - self._spent[0] >= 60.0:
            self._spent.popleft()
        if len(self._spent) >= self._per_minute:
            return False
        self._spent.append(now)
        return True
