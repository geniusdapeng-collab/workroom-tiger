"""Settlement clocks, frozen paper approvals and price-grid isolation."""
from dataclasses import replace
from datetime import datetime

import pandas as pd
import pytest

from trading_system import backtest as bt
from trading_system.exit_engine import simulate_trade
from trading_system.review import monthly
from test_swing_execution import BAR, BPS, DAYS, ENTRY, RISK, plan


def paper(day, history, *, approval=False, on=None):
    decision = plan(day, approve=approval)
    decision.trade_date = on or DAYS[day]
    data = pd.DataFrame.from_dict(history, orient="index", columns=["Open", "High", "Low", "Close"])
    data.index = pd.DatetimeIndex(data.index)
    data["Volume"] = 5_000_000
    return bt.PaperFrame("run-" + decision.trade_date,
                         datetime.fromisoformat(decision.trade_date + "T17:00:00-05:00"),
                         decision, {"NVDA": data, "SMH": data},
                         {"market_ref": "fixture", "approval_ref": "fixture",
                          "decision_ref": "fixture"}, {"NVDA": "2026-12-17"})


def test_weekend_republication_preserves_original_open_and_replays_missing_reports():
    history = {day: BAR for day in DAYS[1:]}
    frames = [paper(0, {}, approval=True),
              paper(0, {}, approval=True, on="2026-12-05"),
              paper(0, {}, approval=True, on="2026-12-06"),
              paper(1, history), paper(6, history)]
    before = bt.run_paper_replay(frames[:-1])
    assert before["open"] == 1 and before["realized"]["win_rate"] is None
    assert before["journal"][0]["mark_session"] == DAYS[1]
    after = bt.run_paper_replay(frames)
    assert len(after["journal"]) == after["stats"]["n_closed"] == 1
    row = after["journal"][0]
    assert (row["date"], row["entry_date"], row["exit_date"]) == (DAYS[0], DAYS[1], DAYS[5])
    assert row["d3_review"]["net_r"] == pytest.approx((102 * .9985 - ENTRY) / RISK)
    assert row["pnl_usd"] == pytest.approx(169.70)
    assert after["account"]["cash"] == pytest.approx(100169.70)
    assert after["realized"]["wins"] == 1 and not after["missing"]


@pytest.mark.parametrize("missing", [True, False])
def test_expired_monday_ticket_cannot_fill_on_tuesday_or_retroactively(missing):
    frames = [paper(0, {}, approval=True)]
    if missing:
        frames.append(paper(1, {}))
    frames.append(paper(2, {DAYS[1]: BAR, DAYS[2]: BAR}))
    result = bt.run_paper_replay(frames)
    assert result["void"] == 1 and not result["open"] and not result["pending"]
    assert result["journal"][0]["outcome_reason"] == "SIGNAL_EXPIRED"
    assert result["stats"]["win_rate"] is None and bool(result["missing"]) == missing


def test_holiday_and_early_close_sessions():
    days = ["2026-11-25", "2026-11-27", "2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03"]
    first = paper(0, {}, approval=True, on=days[0])
    setup = first.result.raw["pick_rationale"]["NVDA"]["entry_setup"]
    setup.update(anchor_date="2026-11-20", confirmation_date=days[0],
                 execution_date=days[1], event_clear_to=days[-1])
    history = {day: BAR for day in days[1:]}
    frames = [first, paper(0, {}, on="2026-11-26"),
              paper(0, history, on=days[1]), paper(0, history, on=days[-1])]
    closed = bt.run_paper_replay(frames)["account"]["closed"][0]
    assert (closed["entry_date"], closed["exit_date"], closed["days"]) == (days[1], days[-1], 5)


def test_replay_rejects_invalid_timestamps_freshness_and_missing_approval():
    first = paper(0, {}, approval=True)
    for bad in ([first, first], [replace(first, references={})],
                [replace(first, admitted_at=first.admitted_at.replace(tzinfo=None))],
                [replace(first, earnings={})], [paper(2, {}, approval=True)]):
        with pytest.raises(ValueError):
            bt.run_paper_replay(bad)
    with pytest.raises(ValueError):
        bt.run_paper_replay([], initial_cash=float("nan"))
    assert bt.run_paper_replay([])["realized"]["win_rate"] is None


def test_d15_hard_deadline_and_first_open_after_suspension():
    rows = [BAR] * 3 + [(106, 108, 105, 107)] * 13

    def play():
        return simulate_trade(*zip(*rows), 0, 95, cost_bps=BPS, swing=True, extension_d4=True)
    assert play().exit_i == 14
    rows[14] = (float("nan"),) * 4
    resumed = play()
    assert resumed.exit_i == 15 and resumed.exit_price == pytest.approx(106 * .9985)
    rows.pop()
    assert play().exit_i == -1


def prices(days=30, signals=(0,), *, template="B"):
    dates = pd.bdate_range("2026-10-01", periods=days)
    series = pd.DataFrame({"Open": 100., "High": 104., "Low": 99., "Close": 102.,
                           "Volume": 5_000_000.}, index=dates)
    panel = bt._Panel({"NVDA": series}, series)
    candidate = bt.CandidateSnap("NVDA", 9, 1, 1, "SMH", "semis", True, template, 100, 95)
    frames = [bt.DayFrame(d, 7, "fixture", [bt.SectorSnap("SMH", 8, 80)],
                          [candidate] if i in signals else []) for i, d in enumerate(dates)]
    return frames, panel


def test_numeric_replay_counts_nonsignal_prices_and_no_same_stock_overlap():
    frames, panel = prices(signals=(0, 1, 2, 3))
    result = bt.run_backtest(frames[:4] + [frames[9]], panel, bt.GateParams(time_stop=5))
    assert result["n_trades"] == 1
    assert len(result["port_returns"]) == 10
    assert result["port_returns"][5] < 0  # Actual sale cost despite missing signal frames.
    trade = result["trades"][0]
    assert trade.exit_i == 5 and trade.entry_i == 1
    assert result["port_total_return"] == pytest.approx(
        trade.weight * (trade.exit_price / (trade.entry * 1.001) - 1), abs=.000051)


def test_missing_open_unrecognized_setup_and_short_tail_do_not_create_results():
    frames, panel = prices()
    assert not bt.run_backtest(frames[:5], panel)["n_trades"]
    assert not bt.run_backtest(*prices(template=""))["n_trades"]
    panel.open.iloc[1, 0] = float("nan")
    assert bt.run_backtest(frames, panel)["realized_win_rate"] is None
    panel.open.iloc[1, 0] = 100
    panel.close.iloc[7, 0] = float("nan")
    partial = bt.run_backtest(frames, panel)
    assert not partial["complete"] and partial["open_tickers"] == ["NVDA"]
    assert partial["realized_win_rate"] is None and not partial["n_trades"]


def test_wfa_holds_each_boundary_and_never_selects_on_the_test_period(tmp_path):
    frames, panel = prices(signals=(0, 8, 14, 15, 23, 29))

    def inspect():
        return bt.run_wfa(frames, panel, grid=[{"tss_gate": 7}, {"tss_gate": 8.5}],
                          train=15, test=15, step=15, min_trades=1)
    baseline = inspect()
    train = bt.run_backtest(frames[:15], panel)
    assert train["n_trades"] == 1 and train["purged_frames"] == 7
    assert baseline["folds"][0]["is_trades"] == baseline["folds"][0]["oos_trades"] == 1
    panel.low.iloc[15:, 0] = 91
    changed = inspect()
    assert baseline["oos_returns"] != changed["oos_returns"]
    assert train == bt.run_backtest(frames[:15], panel)
    for key in ("is_trades", "is_sharpe", "is_params", "is_expectancy"):
        assert baseline["folds"][0][key] == changed["folds"][0][key]
    assert baseline["last_train_params"] == changed["last_train_params"]
    assert not changed["recommended_params"] and not baseline["recommended_params"]
    assert bt.save_tuned_params(baseline, str(tmp_path / "no_tuning.json")) is None
    assert not list(tmp_path.iterdir())


def test_invalid_windows_fail_and_empty_oos_is_undefined():
    frames, panel = prices(signals=())
    for train, test, step in ((0, 1, 1), (1, 1, 0), (10, 10, 9)):
        with pytest.raises(ValueError):
            bt.make_folds(frames, train, test, step)
    with pytest.raises(ValueError):
        bt.run_backtest(frames[::-1], panel)
    oos = bt.run_wfa(frames, panel, grid=[{}], train=15, test=15, step=15)
    assert oos["oos_aggregate"]["win_rate"] is None and oos["dsr"] == 0
    assert oos["folds"][0]["is_sharpe"] is None


def test_all_win_research_remains_a_serializable_rejected_proposal(tmp_path):
    frames, panel = prices(signals=(0, 15))
    result = bt.run_backtest(frames, panel)
    assert result["n_trades"] == 2 and result["profit_factor"] is None
    wfa = bt.run_wfa(frames, panel, grid=[{}], train=15, test=15, step=15, min_trades=1)
    assert wfa["oos_aggregate"]["win_rate"] == 1.0
    assert wfa["oos_aggregate"]["profit_factor"] is None
    proposal = monthly.generate_proposal(wfa, str(tmp_path))
    assert proposal.verdict == "reject"
    stored, = monthly.list_proposals(str(tmp_path), strict=True)
    assert stored.oos_aggregate == wfa["oos_aggregate"]
    assert not (tmp_path / "tuned_params.json").exists()
