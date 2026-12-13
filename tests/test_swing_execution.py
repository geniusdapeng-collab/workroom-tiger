"""Isolated session fixtures for the US short-swing paper account."""
from copy import deepcopy
from datetime import datetime
from types import SimpleNamespace

import pandas as pd
import pytest

from trading_system.activity import portfolio_reservations, risk_groups
from trading_system.calibration import CalibrationLayer
from trading_system.exit_engine import cost_adj_buy, cost_adj_sell, simulate_trade
from trading_system.journal import Journal
from trading_system.paper_ledger import PaperObservations
from trading_system.paper_policy import freeze_entry_budget, opening_allocation
from trading_system.review.weekly import weekly_checkup
from trading_system.short_swing import SWING_POLICY
from trading_system.simulator import Bar, SimEngine, preview_account

DAYS = ["2026-12-04", "2026-12-07", "2026-12-08", "2026-12-09",
        "2026-12-10", "2026-12-11", "2026-12-14"]
BPS = 15.0
ENTRY = cost_adj_buy(100, BPS)
RISK = ENTRY - cost_adj_sell(95, BPS)
CEILING = (110 + 95) * 0.9985 / (2 * 1.0015)
BAR = (100, 103, 99, 102)


def plan(day=0, *, approve=False, shock=False):
    setup = {"policy": SWING_POLICY, "template": "A", "no_chase": True, "key_level": 99,
             "anchor_date": "2026-12-01", "confirmation_date": DAYS[0],
             "resistance": 110, "resistance_date": "2026-11-20",
             "resistance_confirmed": "2026-11-24", "execution_date": DAYS[1],
             "earnings_date": "2026-12-17", "earnings_timing": "after_close",
             "earnings_source_id": "fixture", "event_clear_to": DAYS[5],
             "entry_ceiling": CEILING, "stop_price": 95, "fee_bps": BPS,
             "risk_per_share": RISK, "room_r": (cost_adj_sell(110, BPS) - ENTRY) / RISK,
             "risk_groups": risk_groups("NVDA", "semis", "SMH")}
    pick = SimpleNamespace(ticker="NVDA", chain="semis", sector="SMH", shares=100,
                           entry_template="A", entry_price=100, stop_price=95,
                           risk_usd=100 * RISK, tss_final=8, tos=8, card="标准",
                           time_stop_days=5)
    raw = {"paper_execution_budgeted": True, "swing_policy": SWING_POLICY,
           "entry_budget": {"schema": "tiger.entry-budget.v1", "gross_cap": 0.7, "max_positions": 5},
           "pick_rationale": {"NVDA": {"entry_setup": setup, "signal_adv_usd": 600_000_000,
                                      "size_ratio": 1.0}}}
    return SimpleNamespace(trade_date=DAYS[day], provider="fixture", raw=raw,
                           action="BUY" if approve else "WAIT", picks=[pick] if approve else [],
                           mrs=SimpleNamespace(mrs_star=7, position_cap=(0.4, 0.7), shock=shock))


def market(day, prices):
    def frame(ticker):
        if not prices:
            return None
        rows = [(*prices[i], 5_000_000) for i in sorted(prices)]
        return pd.DataFrame(rows, columns=["Open", "High", "Low", "Close", "Volume"],
                            index=pd.DatetimeIndex([DAYS[i] for i in sorted(prices)]))
    return PaperObservations(datetime.fromisoformat(DAYS[day] + "T17:00:00-05:00"), frame)


def step(book, day, prices, *, approve=False, shock=False):
    return book.step(DAYS[day], plan(day, approve=approve, shock=shock), None,
                     paper=market(day, prices), run_id="fixture-" + DAYS[day],
                     references={"market_ref": "fixture", "approval_ref": "fixture",
                                 "decision_ref": "fixture"})


@pytest.fixture
def book(tmp_path):
    engine = SimEngine(str(tmp_path / "paper.json"))
    step(engine, 0, {}, approve=True)
    step(engine, 0, {}, approve=True)
    assert len(engine.state["pending"]) == 1
    return engine


@pytest.mark.parametrize("quote,reason", [
    (98.999, "opening_below_confirmation"), (99, "opening_below_confirmation"),
    (CEILING + 0.0001, "above_entry_ceiling"), (95, "opening_gap_through_stop"),
    (60, "corporate_action_or_extreme_open_gap")])
def test_rejected_openings_do_not_become_positions_or_losses(book, quote, reason):
    result = step(book, 1, {1: (quote, 104, quote, 103)})
    assert result["events"][0]["reason"] == reason
    assert not book.state["positions"] and not book.state["pending"]
    assert book.stats()["win_rate"] is None
    assert not step(book, 1, {1: BAR})["events"]


@pytest.mark.parametrize("field,value", [("event_clear_to", DAYS[4]), ("fee_bps", 0),
    ("resistance_confirmed", DAYS[1]), ("earnings_date", DAYS[3]),
    ("risk_groups", ["semis"]), ("confirmation_date", "2026-12-03"),
    ("stop_price", 90), ("room_r", float("nan")), ("policy", None)])
def test_broken_swing_evidence_never_falls_back_to_legacy(book, field, value):
    pending = deepcopy(book.state["pending"][0])
    pending["entry_budget"]["entry_setup"][field] = value
    bound = opening_allocation(book.state, pending, Bar(*BAR, date=DAYS[1]),
                               DAYS[1], lambda _: None, ENTRY)
    assert bound == {"shares": 0, "reason": "signal_budget_invalid"}


def test_frozen_opening_enforces_the_narrower_approved_slot_count():
    decision = plan(approve=True)
    decision.raw["entry_budget"]["max_positions"] = 1
    budget = freeze_entry_budget(decision, decision.picks[0])
    assert budget["schema"] == "tiger.pending-budget.v2" and budget["max_positions"] == 1
    pending = {"signal_date": DAYS[0], "entry_budget": budget, "ticker": "NVDA", "shares": 100}
    bound = opening_allocation({"positions": [{"ticker": "AMD"}]}, pending,
                               Bar(*BAR, date=DAYS[1]), DAYS[1], lambda _: None, ENTRY)
    assert bound == {"shares": 0, "reason": "position_slots_exhausted"}


@pytest.mark.parametrize("slots", [None, True, 0, 1.0, 8])
def test_missing_or_invalid_swing_slots_cannot_widen_approval(slots):
    decision = plan(approve=True)
    decision.raw["entry_budget"]["max_positions"] = slots
    with pytest.raises(ValueError, match="position limit"):
        freeze_entry_budget(decision, decision.picks[0])


def test_legacy_budget_keeps_its_original_slot_policy():
    decision = plan(approve=True)
    decision.raw.pop("swing_policy")
    decision.raw["entry_budget"]["max_positions"] = 1
    decision.raw["pick_rationale"]["NVDA"]["entry_setup"] = {"no_chase": False, "entry_ceiling": None}
    budget = freeze_entry_budget(decision, decision.picks[0])
    assert budget["schema"] == "tiger.pending-budget.v1" and budget["max_positions"] == 7


def test_open_reprices_at_full_precision_and_only_shrinks(book):
    prices = {1: (CEILING, 105, 99, 103)}
    step(book, 1, prices)
    pos = book.state["positions"][0]
    assert 0 < pos["shares"] < 100
    assert pos["entry_raw"] == CEILING
    assert pos["risk_usd"] <= 100 * RISK
    assert pos["opening_allocation"]["room_r"] == pytest.approx(1.0)


def test_pending_and_actual_holdings_charge_all_overlaps_once(book):
    gross, groups, names, incomplete = portfolio_reservations(book.state, 100000, swing=True)
    assert not incomplete and names == {"NVDA"} and gross == pytest.approx(100 * ENTRY / 100000)
    assert set(groups) >= {"semis", "ai_compute", "tech:logic", "tech:foundry", "tech:ai_model"}
    assert all(value == pytest.approx(100 * RISK) for value in groups.values())
    held = {"ticker": "VST", "chain": "energy", "sector": "XLE", "entry_price": 100,
            "shares": 100, "last_price": 100, "stop": 71}
    bound = opening_allocation({"cash": 90000, "positions": [held]}, book.state["pending"][0],
                               Bar(*BAR, date=DAYS[1]), DAYS[1],
                               lambda _: (Bar(*BAR, date=DAYS[1]), DAYS[1]), ENTRY)
    assert 0 < bound["shares"] < 20
    assert bound["group_risks_after"]["ai_compute"] <= 0.03
    assert bound["group_risks_after"]["semis"] < 0.01


@pytest.mark.parametrize("prices,days,expected", [
    ([(100, 112, 99, 104), (104, 105, 94, 96)], 2, 0.5),
    ([(100, 112, 94, 111)], 1, -1.0),
    ([BAR, (90, 99, 88, 93)], 2, (cost_adj_sell(90, BPS) - ENTRY) / RISK),
    ([BAR] * 5, 5, (cost_adj_sell(102, BPS) - ENTRY) / RISK)])
def test_daily_and_batch_use_one_exit_clock_and_initial_net_risk(book, prices, days, expected):
    history = {}
    for i, bar in enumerate(prices, start=1):
        history[i] = bar
        step(book, i, history)
    closed = book.state["closed"][0]
    batch = simulate_trade(*zip(*prices), 0, 95, cost_bps=BPS, swing=True)
    assert batch.exit_i + 1 == closed["days"] == days
    assert closed["r_multiple"] == pytest.approx(expected)
    assert batch.r == pytest.approx(expected)
    assert closed["gross_pnl"] - closed["friction_cost"] == pytest.approx(closed["pnl_usd"])
    assert book.state["cash"] == pytest.approx(100_000 + closed["pnl_usd"])
    if days == 5:
        assert any(event["event_type"] == "d3_review" for event in book.state["paper_events"])


def test_missing_d5_defers_exit_until_first_recovered_open(book):
    step(book, 1, {1: BAR})
    prices = {i: BAR for i in range(1, 5)}
    missing = step(book, 5, prices)
    assert missing["observation_status"]["missing"] and not book.state["closed"]
    prices[6] = (97, 103, 94, 101)
    step(book, 6, prices)
    assert book.state["closed"][0]["exit_raw"] == 97
    assert book.state["closed"][0]["days"] == 6


def test_preview_preserves_source_and_blocks_on_unverifiable_equity(book):
    original = deepcopy(book.state)
    missing = preview_account(book.state, DAYS[1], market(1, {}))
    assert missing["valuation_incomplete"]
    assert portfolio_reservations(missing, 100000, swing=True)[3]
    preview = preview_account(book.state, DAYS[1], market(1, {1: BAR}))
    assert preview["positions"] and not preview["pending"]
    assert preview["equity_curve"][-1]["equity"] == pytest.approx(100185)
    assert book.state == original
    with pytest.raises(ValueError, match="Cannot persist"):
        SimEngine.in_memory(book.state).save()


def test_shock_after_close_only_affects_next_open(book):
    step(book, 1, {1: BAR}, shock=True)
    assert book.state["positions"] and not book.state["closed"]
    step(book, 2, {1: BAR, 2: (101, 105, 90, 96)})
    assert book.state["closed"][0]["exit_raw"] == 101


def test_optional_extension_is_a_separate_d4_decision_and_never_passes_d15():
    rows = [BAR] * 3 + [(102, 108, 100, 107)] * 14
    normal = simulate_trade(*zip(*rows), 0, 95, cost_bps=BPS, swing=True)
    trial = simulate_trade(*zip(*rows), 0, 95, cost_bps=BPS, swing=True, extension_d4=True)
    assert normal.exit_i == 4 and trial.exit_i == 4  # D5 dips below new break-even stop.
    rows[4:] = [(106, 108, 105, 107)] * 13
    extended = simulate_trade(*zip(*rows), 0, 95, cost_bps=BPS, swing=True, extension_d4=True)
    assert extended.exit_i == 14
    early = simulate_trade(*zip(*rows), 0, 95, cost_bps=BPS, swing=True, risk_exit_i=2)
    assert early.exit_i == 2


def test_paper_dollar_outcomes_override_historically_rounded_r(tmp_path):
    journal = Journal(tmp_path / "journal.json")
    assert journal.stats(paper_only=True)["win_rate"] is None
    journal.records = [dict(date=DAYS[0], ticker=f"T{i}", entry_date=DAYS[1], status="closed",
                            signal_id=f"s{i}", r=0.0, pnl_usd=pnl, tss_final=8.0,
                            accounting_basis="paper_execution", paper_event_ids={"filled": "f", "closed": "c"})
                       for i, pnl in enumerate((0.95, 0, -0.95))]
    summary = journal.stats(paper_only=True)
    assert summary["flat"] == summary["losses"] == summary["wins"] == 1
    assert summary["win_rate"] == 1 / 3
    assert weekly_checkup(journal.records)["stats"]["win_rate"] == 1 / 3
    layer = CalibrationLayer(min_samples=3)
    samples = layer.collect_samples(journal.records, paper_only=True)
    assert [sample["win"] for sample in samples] == [True, False, False]
    assert layer.summarize(samples)["monotonic"] is None
