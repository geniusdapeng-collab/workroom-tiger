"""Readable, offline transmission maps preserve missing values and frozen signals."""
from copy import deepcopy

import pytest

from trading_system.data_models import PipelineResult
from trading_system.report_html import _transmission_map, render_html


@pytest.mark.parametrize("value, label, kind", [
    (0, "传导弱", "weak"), (.329, "传导弱", "weak"),
    (.33, "传导中", "middle"), (.659, "传导中", "middle"),
    (.66, "传导强", "strong"), (1, "传导强", "strong"),
])
def test_chain_grade_preserves_cutoffs_and_does_not_shift_a_missing_first_link(value, label, kind):
    chart = _transmission_map({"leading_link": "downstream",
                               "transmission": {"midstream": {"downstream": value}}})
    assert chart.count('class="tc-stage') == 3
    assert chart.index("上游") < chart.index("未给出") < chart.index("中游") < chart.index(label) < chart.index("下游")
    assert f'class="tc-route tc-{kind}"' in chart
    assert 'tc-lead">下游<small>领涨' in chart
    assert chart.count("tc-lead") == 1 and chart.count("tc-absent") == 1


@pytest.mark.parametrize("missing", [None, False, -1, 1.01, float("nan"), float("inf"), "<input>", {}, []])
def test_missing_invalid_or_foreign_links_are_not_weak_signals(missing):
    chart = _transmission_map({"leading_link": "<img>", "transmission": {
        "upstream": {"midstream": missing, "downstream": 1},
        "midstream": None, "unknown": {"downstream": 1},
    }})
    assert chart.count("tc-absent") == 2 and chart.count("未给出") == 2
    assert not any(text in chart for text in ("tc-lead", "传导弱", "传导强", "<input", "<img"))
    assert chart == _transmission_map({}) == _transmission_map({"transmission": False})


def test_new_report_renders_ranked_maps_without_svg_or_script_and_keeps_evidence():
    signals = [
        dict(chain_id="equipment", prosperity=2.4, risk_level=8, bonus_hint=.90, leading_link="upstream"),
        dict(chain_id="memory", prosperity=7.6, risk_level=None, bonus_hint=1.12, leading_link="midstream",
             transmission={"upstream": {"midstream": .18}, "midstream": {"downstream": .9}},
             evidence=["链20日动量 +1.5% 领涨环节 midstream", "<script>unsafe()</script>"],
             degraded_components=["risk"]),
    ]
    original = deepcopy(signals)
    page = render_html(PipelineResult("2026-12-11", "offline", raw={"tech_signals": signals}))
    board = page.split('<div class="tc-board">', 1)[1].split("<h2>", 1)[0]
    assert "本期有 2 条科技赛道可排名" in page and "六条科技赛道中景气居首" not in page
    assert board.index("存储产业链") < board.index("半导体设备链")
    assert board.count('class="tc-card"') == board.count('aria-label="产业链传导"') == 2
    assert board.index("传导弱") < board.index("中游<small>领涨") < board.index("传导强")
    for text in ("7.6｜火热", "2.4｜降温", "未知", "高", "对板块评分构成拖累", "对板块评分构成支撑",
                 "缺少风险证据时不能推定安全", "领涨环节： 中游", "&lt;script&gt;unsafe()&lt;/script&gt;"):
        assert text in board
    assert "<script" not in board and "<svg" not in board and "url(#ah)" not in page
    assert signals == original


@pytest.mark.parametrize("invalid", [None, False, float("nan"), float("inf"), "<s>"])
def test_no_prosperity_has_an_explicit_empty_state_without_a_fake_ranking(invalid):
    page = render_html(PipelineResult("2026-12-11", "offline", raw={
        "tech_signals": [{"chain_id": "memory", "prosperity": invalid}]}))
    assert "暂无可用景气读数" in page and "六条科技赛道中景气居首" not in page
    assert "本期缺少可排序的科技赛道景气读数" in page
    assert '<div class="tc-board">' not in page
