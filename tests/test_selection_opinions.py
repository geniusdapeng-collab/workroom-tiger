"""Checks selection and trading opinions against final reported decisions."""
from copy import deepcopy

from trading_system.data_models import MRSResult, PipelineResult, StockCandidate, TradePick
from trading_system.selection_opinions import selection_opinions


def signal(symbol):
    return TradePick(symbol, 8.2, 4.0, "C", 100, 95, 5, .05, 25, "test", "XLP", "")


def test_high_scores_need_a_selection_reason_and_cannot_authorize_buy():
    candidates = [StockCandidate("RANK", tss_final=9.8),
                  StockCandidate("SHAPE", tss_final=8.2, entry_template="C"),
                  StockCandidate("MODEL", tss_final=8.9)]
    result = PipelineResult("2026-12-02", "test", watchlist=candidates, action="AVOID",
                            mrs=MRSResult(3.32,4,.8,2.66,allow_new_positions=False))
    decisions = [{"symbol":"MODEL","action":"watch","why_this":"相对强度改善","entry_condition":"等待公告"}]
    original = deepcopy(result)
    rows = selection_opinions(result, None, decisions)
    assert [r["symbol"] for r in rows] == ["MODEL", "SHAPE", "RANK"]
    assert all(not r["buy"] and "暂停新开仓" in r["reason"] for r in rows)
    assert "趋势回撤企稳" in rows[1]["selection"]
    assert "尚无确认的入场形态" in rows[2]["selection"]
    assert rows[0]["condition"] == "等待公告" and result == original


def test_positive_requires_final_plan_and_applicable_security_checks():
    result = PipelineResult("2026-12-02", "test", action="BUY", picks=[signal("ABC")],
                            raw={"model":{"required":True}})
    decisions = [{"symbol":"ABC","action":"buy","why_this":"量价和公司证据均已核验"}]
    status = {"securities":[{"symbol":"ABC","state":"BUY","qualified":True}]}
    positive, = selection_opinions(result,status,decisions)
    assert positive["buy"] and "100" in positive["reason"] and "95" in positive["reason"]
    assert not selection_opinions(result,status,None)[0]["buy"]
    assert not selection_opinions(result,status,[{"symbol":"ABC","action":"watch"}])[0]["buy"]
    status["securities"][0].update(state="WAIT_EVIDENCE",qualified=False)
    negative, = selection_opinions(result,status,decisions)
    assert not negative["buy"] and "证据仍有缺口" in negative["reason"]
    result.picks.clear()
    assert not selection_opinions(result,None,decisions)[0]["buy"]


def test_limits_supplement_only_and_handles_no_results_and_blocked_accounts():
    result = PipelineResult("2026-12-02","test")
    assert selection_opinions(result,None,None) == []
    result.watchlist = [StockCandidate(str(i),tss_final=i,entry_template="C") for i in range(7)]
    result.picks = [signal("Z")]
    result.raw = {"currency_policy":{"execution_blocked":True}}
    rows = selection_opinions(result,None,None)
    assert [r["symbol"] for r in rows] == ["Z","6","5","4","3","2","1","0"]
    assert all(not r["buy"] for r in rows)


def test_native_html_and_markdown_show_same_opinion_at_the_front():
    from trading_system.report import render_markdown
    from trading_system.report_html import render_html
    result = PipelineResult("2026-12-02", "test",
                            watchlist=[StockCandidate("ABC", tss_final=8.2, entry_template="C")])
    for action, picks, expected in [("AVOID", [], "暂不建议买入"), ("BUY", [signal("ABC")], "建议买入（纸面计划）")]:
        result.action, result.picks = action, picks
        for doc in (render_html(result), render_markdown(result)):
            assert "本期选股与买入意见" in doc and "为什么入选" in doc
            assert expected in doc and "趋势回撤企稳" in doc
