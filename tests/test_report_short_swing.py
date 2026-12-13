"""Version and accounting boundaries for the offline US short-swing report."""
from copy import deepcopy
from dataclasses import asdict

import pytest

from trading_system.agents.risk_manager_agent import RiskManagerAgent
from trading_system.data_models import PipelineResult, SectorScore
from trading_system.report import render_markdown, to_json
from trading_system.report_html import _agg_rs, _result_from_json, render_html
from trading_system.selection_opinions import REASONS
from trading_system.short_swing import SWING_POLICY
from test_short_swing import context


def report_case(tmp_path):
    ctx = context(tmp_path)
    ctx["swing_market"]["observed_weight"] = .90
    RiskManagerAgent(None).execute(ctx)
    raw = {key: ctx[key] for key in ("swing_market", "swing_policy", "swing_breadth",
        "pick_rationale", "rejections", "entry_budget")}
    raw["market"] = {"market_id": "us", "currency": "USD"}
    return PipelineResult(ctx["trade_date"], "offline", mrs=ctx["mrs"], sectors=ctx["sectors"],
        watchlist=ctx["watchlist"], picks=ctx["picks"], action=ctx["action"], raw=raw)


def test_report_keeps_frozen_plan_after_json_roundtrip(tmp_path):
    case = report_case(tmp_path)
    case.sectors.append(SectorScore("XLRE", 7.4))
    restored = _result_from_json(to_json(case, str(tmp_path), strict=True))
    before = deepcopy(asdict(restored))
    page = render_html(restored)
    for expected in ("2026.12.12", "风险分档值", "90%", "纸面交易卡", "放量突破后缩量回踩",
                     "收缩后当日放量突破", "回撤后收复均线", "第 3 日复查", "第 5 日",
                     "2026-12-18", "净空间", "剔除本股后", "广度待核", "未附白皮书 PDF"):
        assert expected in page
    for old in ("1–15 天", "5–7 日", "40/40/20", "热区链支撑", "2026-10-30",
                "成本线/最近支撑", "v3.1", "nan%", "NoneR", "下载完整白皮书"):
        assert old not in page
    assert asdict(restored) == before


def test_report_scope_and_missing_filters_survive_markdown_projection(tmp_path):
    from trading_system.data_models import ChainState

    case = report_case(tmp_path)
    case.chains = [ChainState("fixture", "无广度", 7, "扩张")]
    restored = _result_from_json(to_json(case, str(tmp_path), strict=True))
    before = deepcopy(asdict(restored))
    page, markdown = render_html(restored), render_markdown(restored)
    for output in (page, markdown):
        assert "Tiger 美股公开情报研究 v2" in output and "《TigerBot 美股短线交易白皮书》" in output
        assert "风险分档值" in output and "批准总仓上限" in output
    assert "未记录完整的价格和成交额门槛" in markdown
    assert "None" not in markdown and "通道状态: 未记录" in markdown
    assert "校验 0 笔买入请求，全部放行" not in markdown
    assert asdict(restored) == before
    restored.raw["market"]["scan_filters"] = {"min_price": 10, "min_adv": 100_000_000}
    assert "20 日平均成交额 ≥ 100,000,000 USD" in render_markdown(restored)
    restored.raw["swing_policy"] = "unrecognized"
    assert "风险分档值" not in render_markdown(restored)


def test_blocked_has_reasons_and_no_plan(tmp_path):
    case = report_case(tmp_path)
    case.picks, case.action = [], "WAIT"
    case.raw["swing_earnings"] = {"PG": {"date": "<invalid>"}}
    case.raw["rejections"] = {"candidates": [{"ticker": "PG", "reasons": ["event_window_unknown"]}],
                              "overlapping_reason_counts": {"insufficient_net_room": 1, "<other>": 3}}
    page = render_html(case)
    assert "本轮阻断原因" in page and REASONS["event_window_unknown"] in page
    assert "净空间不足 1R" in page and "纸面交易卡 ·" not in page
    assert "&lt;other&gt;" in page and "&lt;invalid&gt;" in page
    assert "<other>" not in page and "<invalid>" not in page


@pytest.mark.parametrize("swing", [False, True])
def test_zero_closed_is_not_zero_win_rate(tmp_path, swing):
    case = report_case(tmp_path) if swing else PipelineResult("2026-12-11", "offline")
    stats = {"accounting_basis": "paper_execution", "win_rate": None, "expectancy_r": None,
             "closed": 0, "last20": {"win_rate": None}, "last50": None}
    page = render_html(case, stats, [{"swing_policy": SWING_POLICY, "accounting_basis": "paper_execution",
                                      "status": "pending", "ticker": "PG"}])
    assert "近20笔 暂无结果 · 近50笔 暂无结果" in page
    assert "待成交 1 笔" in page and "NoneR" not in page


def test_net_outcomes_never_mix_versions_or_hypotheses(tmp_path):
    rows = [{"accounting_basis": "paper_execution", "ticker": "PG", "swing_policy": SWING_POLICY,
             "status": "closed", "r": 0.0, "pnl_usd": pnl, "win": False, "template": "A"}
            for pnl in (.01, 0., -.01)]
    assert _agg_rs(rows)["win_rate"] == 1 / 3
    rows.extend([dict(rows[0], ticker="EARLIER", swing_policy="legacy"),
                 dict(rows[0], ticker="HYPOTHESIS", accounting_basis="legacy_hypothesis")])
    before = deepcopy(rows)
    page = render_html(report_case(tmp_path), {"closed": 5, "win_rate": .6}, rows)
    assert "3 笔已结算" in page and "33.3%" in page and "近20笔 33.3%" in page
    assert "EARLIER" not in page and "HYPOTHESIS" not in page and rows == before
    rows[1].pop("pnl_usd")
    with pytest.raises(ValueError, match="净美元"):
        render_html(report_case(tmp_path), journal_entries=rows)
