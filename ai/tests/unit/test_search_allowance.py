from __future__ import annotations

from app.application.search.allowance import MinuteAllowance


class Clock:
    def __init__(self) -> None:
        self.now = 100.0

    def __call__(self) -> float:
        return self.now


def test_it_runs_out_and_refills_as_the_minute_slides():
    clock = Clock()
    allowance = MinuteAllowance(2, clock)

    assert allowance.spend()
    clock.now += 30
    assert allowance.spend()
    assert not allowance.spend()

    clock.now += 30
    assert allowance.spend(), "the first spend is a minute old"
    assert not allowance.spend(), "the second is not"


def test_a_refused_spend_costs_nothing():
    clock = Clock()
    allowance = MinuteAllowance(1, clock)
    allowance.spend()
    for _ in range(5):
        allowance.spend()

    clock.now += 60
    assert allowance.spend()


def test_zero_refuses_everything():
    assert not MinuteAllowance(0).spend()
