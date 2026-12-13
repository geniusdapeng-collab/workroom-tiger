"""A weekend review is still required while all approved positions are pending."""
from pathlib import Path

from trading_system.governance_bridge import GovernanceBridge
from trading_system.review.chief import ReviewChief


def test_empty_weekend_review_has_no_artificial_win_rate(tmp_path):
    bridge = GovernanceBridge(str(tmp_path / "events.jsonl"), strict=True)
    review = ReviewChief(out_dir=str(tmp_path), bridge=bridge, strict=True)
    result = review.daily("2026-12-12")
    assert result["weekly"]["stats"]["win_rate"] is None
    assert result["weekly"]["stats"]["expectancy_r"] is None
    text = Path(result["memo_path"]).read_text(encoding="utf-8")
    assert "暂无已结算交易" in text and "胜率 0.0%" not in text
    assert bridge.records()[-1]["payload"]["decision"]["action"] == "review.daily"
