import pandas as pd

from trading_system.data_models import PipelineResult, StockCandidate
from trading_system.ledger_io import read_json_strict
from trading_system.recommendation_history import HISTORY_FILE, update
from trading_system.recommendation_views import change_summary, history_section
from trading_system.selection_opinions import selection_opinions


def run(root, day, symbols, prices, provider=None):
    result = PipelineResult(day, "test", watchlist=[StockCandidate(s, tss_final=8) for s in symbols],
                            raw={"selection_price_window": prices, "market": {"market_id": "us"}})
    update(result, root, provider)
    return result.raw["recommendations"]


def test_later_run_updates_original_record_even_after_leaving_the_scan(tmp_path, monkeypatch):
    run(tmp_path, "2026-11-25", ["PG"], {"PG": {"2026-11-25": 100}})
    frame = pd.DataFrame({"Close": [100, 102, 500]},
                         index=pd.to_datetime(["2026-11-25", "2026-11-27", "2026-11-30"]))
    calls = []
    def fetch(provider, method, symbol, days):
        calls.append(symbol)
        return frame
    monkeypatch.setattr("trading_system.pipeline._single_with_fallback", fetch)
    result = run(tmp_path, "2026-11-27", ["HD"], {}, object())
    points = result["history"]["2026-11-25"]["stocks"]["PG"]
    assert "PG" in calls and list(result["current"]) == ["HD"]
    assert points == {"2026-11-25": 100, "2026-11-27": 102}
    assert "2026-11-26" not in result["sessions"]
    assert "+2.00%" in history_section(result)
    assert read_json_strict(tmp_path / HISTORY_FILE)["2026-11-25"]["PG"] == points


def test_gaps_can_be_repaired_same_symbol_multiple_cohorts_and_stop_at_five(tmp_path):
    days = ["2026-11-25", "2026-11-27", "2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"]
    prices = {d: 100 + i for i, d in enumerate(days)}
    run(tmp_path, days[0], ["PG"], {"PG": {days[0]: 100}})
    run(tmp_path, days[1], [], {})
    current = run(tmp_path, days[2], ["PG"], {"PG": prices})
    assert current["current"]["PG"]["prior"] == [days[0]]
    assert set(current["current"]["PG"]["closes"]) == set(days[:3])
    for _ in range(2):
        run(tmp_path, days[-1], [], {"PG": prices})
    ledger = read_json_strict(tmp_path / HISTORY_FILE)
    assert list(ledger[days[0]]["PG"]) == days[:6]
    assert list(ledger[days[2]]["PG"]) == days[2:]
    assert "+5.00%" in change_summary(days[0], ledger[days[0]]["PG"])


def test_ten_candidates_sorted_and_no_buy_without_approval():
    result = PipelineResult("2026-12-02", "test", watchlist=[
        StockCandidate(f"S{i:02}", tss_final=i / 2 + 1) for i in range(15)])
    rows = selection_opinions(result, None, None)
    assert [r["symbol"] for r in rows] == [f"S{i:02}" for i in range(14, 4, -1)]
    assert all(not r["buy"] and "动能" in r["selection"] for r in rows)
