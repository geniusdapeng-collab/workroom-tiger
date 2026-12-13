"""Offline boundary and replay checks for the short-swing selection policy."""
from datetime import date
from types import SimpleNamespace

import pandas as pd
import pytest

from trading_system import config, short_swing
from trading_system.agents import RiskManagerAgent, SectorAgent, TSSAgent, UniverseScannerAgent
from trading_system.agents.universe_scanner_agent import rank_universe
from trading_system.chains import chain_of, mainline_tickers
from trading_system.data_models import MRSResult, SectorScore, StockCandidate
from trading_system.events import EventCalendar
from trading_system.market_close import scheduled_open, next_scheduled_close
from trading_system.options_metrics import score_options
from trading_system.swing_risk import event_window

DAYS = [d for d in pd.date_range("2025-01-01", "2026-12-11") if scheduled_open(d.date())][-260:]
DATE = DAYS[-1].date().isoformat()


def bars(kind="A", target=True):
    rows = [(99., 100., 98., 99., 1e6)] * 257
    rows += [(99., 102., 99., 101.8, 2e6), (101., 101.6, 100.1, 100.4, 5e5),
             (100.6, 102.5, 100.5, 102.4, 2e6)]
    if kind == "B":
        rows = []
        for i in range(1, 260):
            px = 85 + i * 0.05
            width = 0.25 if i > 240 else 2
            rows.append((px, px + width, px - width, px, 5e5 if i >= 255 else 1e6))
        rows.append((98., 101., 97.8, 100.9, 2e6))
    if kind == "C":
        rows = []
        for i in range(1, 259):
            px = 80 + i * 0.1
            rows.append((px, px + 0.4, px - 0.4, px, 1e6 if i < 257 else 5e5))
        rows += [(105.5, 105.7, 104.7, 105., 4e5), (105., 106.2, 104.9, 106., 1e6)]
    frame = pd.DataFrame(rows, index=DAYS, columns=short_swing.PRICE_COLUMNS)
    if target:
        frame.loc[DAYS[80], "High"] = 120.
        frame.loc[DAYS[90], "High"] = 115.
    return frame


@pytest.mark.parametrize("kind,lag", [("A", 2), ("B", 0), ("C", 1)])
def test_templates_are_dated_and_same_on_both_scans(kind, lag):
    frame = bars(kind)
    setup = short_swing.detect_setup(frame)
    assert setup.template == kind == TSSAgent.entry_template_for(frame, swing=True)
    assert setup.anchor_date == DAYS[-lag - 1].date().isoformat()
    assert setup.confirmation_date == DATE
    assert 0 < setup.stop_price < setup.key_level < frame.Close.iloc[-1]
    market = {"spy": frame, "stock_ohlcv": {"PG": frame}}
    ctx = {"swing_policy": short_swing.SWING_POLICY, "market_data": market}
    provider = SimpleNamespace(synthetic=True, options_chain_snapshot=lambda t: None)
    scanner = UniverseScannerAgent(provider, ["PG"], top_n=0, include_entry_setups=True)
    scanner.execute(ctx)
    result, = TSSAgent(provider).execute(ctx)
    assert (result.entry_template, result.key_level, result.stop_price) == (
        setup.template, setup.key_level, setup.stop_price)


def test_only_first_recovery_of_original_breakout():
    frame = bars()
    assert short_swing.detect_setup(frame).key_level == 100.
    frame.loc[DAYS[-2], "Low"] = 99.99
    assert TSSAgent.entry_template_for(frame, swing=True) != "A"
    frame = bars()
    frame.loc[DAYS[-2], "Volume"] = 2e6
    assert TSSAgent.entry_template_for(frame, swing=True) != "A"
    frame = bars()
    for row in [(102., 102.1, 100.2, 100.8, 4e5), (101., 103., 100.5, 102.7, 2e6)]:
        day = next_scheduled_close(frame.index[-1].date()).date()
        frame.loc[pd.Timestamp(day)] = row
    assert TSSAgent.entry_template_for(frame, swing=True) != "A"


def test_stale_burst_and_falling_knife_rejected():
    frame = bars("B")
    day = next_scheduled_close(frame.index[-1].date()).date()
    frame.loc[pd.Timestamp(day)] = (99., 100., 97., 97.5, 5e5)
    assert TSSAgent.entry_template_for(frame, swing=True) != "B"
    frame = bars("C")
    frame.iloc[-1] = (105., 105.5, 104., 104.3, 5e5)
    assert TSSAgent.entry_template_for(frame, swing=True) == ""


def test_full_history_complete_sessions_and_legacy_cutoff():
    full = bars()
    gap = full.copy()
    gap.index = full.index[:-1].append(pd.DatetimeIndex(["2026-12-14"]))
    invalid = full.copy()
    invalid.loc[DAYS[12], "Volume"] = float("nan")
    for frame in (full.tail(259), invalid, gap):
        assert not short_swing.valid_history(frame)
        assert not rank_universe(["PG"], {"spy": full, "stock_ohlcv": {"PG": frame}}, swing=True)[0]
    assert rank_universe(["PG"], {"spy": full, "stock_ohlcv": {"PG": full.tail(156)}})[0]


def test_only_confirmed_unbroken_overhead_pivot():
    frame = bars()
    assert short_swing.resistance(frame)["resistance"] == 115
    frame.loc[DAYS[100]] = (99., 118., 98., 117., 1e6)
    assert short_swing.resistance(frame)["resistance"] == 118
    frame = bars(target=False)
    frame.loc[DAYS[-2], "High"] = 113.
    assert short_swing.resistance(frame) is None


def test_coverage_not_universe_breadth():
    frame = bars()
    members = sorted(mainline_tickers(["XLP"]))
    universe = {symbol: frame.Close for symbol in members}
    assert short_swing.sector_coverage("XLP", universe, frame.Close)["reliable"]
    for etf in ("XLP", "XLRE"):
        coverage = short_swing.sector_coverage(etf, {k: universe[k] for k in members[:2]}, frame.Close)
        assert not coverage["reliable"]
    ctx = {"swing_policy": short_swing.SWING_POLICY, "swing_market": {"eligible_score": 6},
           "market_data": {"spy": frame, "sector_etfs": {"XLRE": frame}, "universe_closes": universe}}
    assert not SectorAgent(None).execute(ctx)[0].in_main_pool


def test_prior_options_move_not_today_and_expiry_roll(tmp_path):
    hist = [{"observed_date": d.date().isoformat(), "contract_scope": "all-calls:expiry1",
             "call_oi": 100 if i < 11 else 200, "pcr_oi": 1, "atm_iv": 0.5}
            for i, d in enumerate(DAYS[-13:-1])]
    store = SimpleNamespace(load=lambda ticker: hist)
    snap = {"observed_date": DATE, "contract_scope": "all-calls:expiry1",
            "call_oi": None, "pcr_oi": None, "atm_iv": None}
    provider = SimpleNamespace(synthetic=True, options_chain_snapshot=lambda ticker: snap)
    def read():
        return score_options("PG", provider, store=store, swing_session=DAYS[-1].date())
    assert read()["s_options"] is None
    assert read()["raw"]["call_oi_chg"] is None
    snap["call_oi"] = 400
    assert read()["raw"]["call_oi_chg"] == 1 and read()["s_options"] is None
    snap["contract_scope"] = "all-calls:expiry2"
    assert read()["raw"]["call_oi_chg"] is None
    snap["contract_scope"] = "all-calls:expiry1"
    hist.pop()
    assert read()["raw"]["call_oi_chg"] is None


def context(tmp_path, market=6.1, symbols=("PG",), raw=8., adjusted=8.):
    frame = bars()
    setup = short_swing.detect_setup(frame)
    cal = EventCalendar(override_path=str(tmp_path / "unused.json"))
    candidates = []
    for symbol in symbols:
        cal.register_earnings(symbol, "2027-01-05")
        candidates.append(StockCandidate(symbol, chain_id=chain_of(symbol)[0], price=setup.facts["close"],
            adv_usd=2e8, atr_pct=0.02, tss=raw, tss_final=adjusted, key_level=setup.key_level,
            stop_price=setup.stop_price, entry_template=setup.template))
    coverage = short_swing.sector_coverage("XLP", {symbol: frame.Close
        for symbol in mainline_tickers(["XLP"])}, frame.Close)
    return dict(swing_policy=short_swing.SWING_POLICY, trade_date=DATE, market_data={
        "stock_ohlcv": {symbol: frame for symbol in symbols}}, sectors=[
        SectorScore("XLP", 8., breadth=coverage["breadth"], in_main_pool=True)],
        mrs=MRSResult(market, 0, 1, market, position_cap=(0.1, 0.25) if market < 6 else (0.4, 0.7),
                      allow_new_positions=market >= 4),
        swing_market={"eligible_score": market}, swing_breadth={"XLP": coverage},
        watchlist=candidates, event_calendar=cal, paper_execution_budgeted=True,
        portfolio_state={"cash": 100000, "positions": [], "pending": []})


@pytest.mark.parametrize("market,expected", [(3.99, 0), (4., 0), (5.49, 0), (5.5, 1), (5.99, 1), (6., 1)])
def test_risk_tiers_and_binding(tmp_path, market, expected):
    ctx = context(tmp_path, market)
    picks = RiskManagerAgent(None).execute(ctx)
    assert len(picks) == expected
    if picks:
        data = ctx["pick_rationale"]["PG"]
        plan = data["entry_setup"]
        assert data["size_ratio"] == (0.35 if market < 6 else 1.)
        assert plan["room_r"] >= 1 and plan["key_level"] < picks[0].entry_price <= plan["entry_ceiling"]
        assert picks[0].risk_usd == picks[0].shares * plan["risk_per_share"]
        assert picks[0].time_stop_days == 5 and plan["event_clear_to"] == "2026-12-18"


@pytest.mark.parametrize("raw,adjusted", [(7.19, 8.), (8., 7.19), (float("nan"), 9.)])
def test_both_scores_required(tmp_path, raw, adjusted):
    ctx = context(tmp_path, raw=raw, adjusted=adjusted)
    assert not RiskManagerAgent(None).execute(ctx)


def test_no_hot_exception_or_offset(tmp_path):
    ctx = context(tmp_path)
    ctx["chain_map"] = {"consumer": SimpleNamespace(hot=True)}
    ctx["sectors"][0].in_main_pool = False
    assert not RiskManagerAgent(None).execute(ctx)
    ctx["sectors"][0].in_main_pool = True
    ctx["tech_signals"] = [{"main_chain": "consumer", "known_alert_level": 8}]
    assert not RiskManagerAgent(None).execute(ctx)


def test_event_window_and_expiration(tmp_path):
    ctx = context(tmp_path)
    ctx["swing_earnings"] = {"PG": {"date": "2026-12-18", "source_id": "IR", "timing": "after_close"}}
    assert event_window(ctx, "PG", DATE)[1] == "event_window_unknown"
    ctx["event_calendar"].register_earnings("PG", "2026-12-18")
    assert event_window(ctx, "PG", DATE)[1] is None
    ctx["swing_earnings"]["PG"]["timing"] = "before_open"
    assert event_window(ctx, "PG", DATE)[1] == "earnings_in_window"
    assert event_window(ctx, "UNKNOWN", DATE)[1] == "event_window_unknown"
    ctx["trade_date"] = "2026-12-14"
    assert event_window(ctx, "PG", DATE)[1] == "setup_expired"


def test_ranking_cash_and_reserved_slots(tmp_path):
    ctx = context(tmp_path, symbols=("PG", "KO"))
    ctx["portfolio_state"]["cash"] = 103.
    picks = RiskManagerAgent(None).execute(ctx)
    assert [(p.ticker, p.shares) for p in picks] == [("KO", 1)]
    ctx = context(tmp_path, symbols=("PG", "KO"))
    ctx["portfolio_state"]["pending"] = [{"ticker": "PG", "shares": 1, "entry_ref": 100., "risk_usd": 2.}]
    assert not RiskManagerAgent(None, max_picks=1).execute(ctx)


def test_scanner_to_budget_and_stored_evidence(tmp_path):
    from trading_system.data_models import PipelineResult
    from trading_system.paper_policy import freeze_entry_budget

    ctx = context(tmp_path)
    ctx["market_data"]["spy"] = bars()
    provider = SimpleNamespace(synthetic=True, options_chain_snapshot=lambda t: None)
    UniverseScannerAgent(provider, ["PG"], include_entry_setups=True).execute(ctx)
    candidate, = TSSAgent(provider).execute(ctx)
    assert min(candidate.tss, candidate.tss_final) >= config.OPEN_LONG["tss"]
    pick, = RiskManagerAgent(provider).execute(ctx)
    result = PipelineResult(DATE, "test", picks=[pick], raw={
        "entry_budget": ctx["entry_budget"], "pick_rationale": ctx["pick_rationale"]})
    frozen = freeze_entry_budget(result, pick)
    assert frozen["entry_ceiling"] > pick.entry_price > candidate.key_level
    assert frozen["entry_friction_bps"] == 20.
    assert frozen["execution_date"] == "2026-12-14"


@pytest.mark.parametrize("target,reason", [(0, "resistance_unknown"), (103., "insufficient_net_room")])
def test_no_self_issued_target(tmp_path, target, reason):
    ctx = context(tmp_path)
    frame = bars(target=False)
    if target:
        frame.loc[DAYS[80], "High"] = target
    ctx["market_data"]["stock_ohlcv"]["PG"] = frame
    assert not RiskManagerAgent(None).execute(ctx)
    assert reason in ctx["rejections"]["overlapping_reason_counts"]


def test_discount_can_veto_despite_higher_observation_score(tmp_path):
    ctx = context(tmp_path, market=4.4)
    ctx["swing_market"].update(eligible_score=3.96)
    assert not RiskManagerAgent(None).execute(ctx)
    assert ctx["action"] == "AVOID"
    assert "风险分档值 3.96" in ctx["market_view"]


def test_secondary_bucket_does_not_use_an_unqualified_main_sector():
    scores = [SectorScore(symbol, score, breadth=50.) for symbol, score in
              [("AAA", 7.5), ("BBB", 7.49), ("CCC", 7.)]]
    short_swing.select_sectors(scores, 6., {s.etf: {"reliable": True} for s in scores})
    assert [s.etf for s in scores if s.in_sub_pool] == ["BBB"]


def test_legacy_tuning_cannot_change_versioned_approval(tmp_path, monkeypatch):
    monkeypatch.setitem(config.OPEN_LONG, "mrs", 6.5)
    monkeypatch.setitem(config.OPEN_LONG, "tss", 8.5)
    monkeypatch.setattr(config, "SHS_MAIN_POOL", 8.5)
    ctx = context(tmp_path, market=6.0, raw=7.2, adjusted=7.2)
    pick, = RiskManagerAgent(None).execute(ctx)
    detail = ctx["pick_rationale"][pick.ticker]
    assert detail["size_ratio"] == 1.0
    assert detail["gate"]["mrs"]["threshold"] == 6.0
    assert detail["gate"]["shs"]["threshold_main"] == 7.5
    assert detail["gate"]["tss"]["threshold"] == 7.2
