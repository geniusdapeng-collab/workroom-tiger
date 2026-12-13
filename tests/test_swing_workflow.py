"""The new research population, account, and calendar are replayable inputs."""
from copy import deepcopy
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
import json
import subprocess

import pytest

from trading_system.intelligence_workflow import build_frontier, verify_frontier
from trading_system.redline.execution import ExecutionContractError
from trading_system.short_swing import SWING_POLICY
from trading_system import swing_calendar as cal, swing_workflow as wf
from test_short_swing import bars


def test_setups_and_holdings_precede_freeze_without_extra_research():
    data = {"spy": bars(), "stock_ohlcv": {"KO": bars("C"), "PG": bars(), "QQQ": bars("B")}}
    universe = list(data["stock_ohlcv"])
    ids = {s: "us:" + s for s in universe}
    opts = dict(as_of=datetime(2026, 12, 11, 23, tzinfo=timezone.utc), market_snapshot_ref={"sha256": "a" * 64},
                portfolio_state={"positions": [{"ticker": "KO"}], "pending": []}, top_n=1)
    front = build_frontier(data, universe, ids, swing=True, **opts)
    assert front["swing_policy"] == SWING_POLICY and front["symbols"][0] == "KO"
    assert len(front["symbols"]) == 2
    assert front["setup_discovery"]["templates"] == {"PG": "A", "QQQ": "B", "KO": "C"}
    assert len(front["setup_discovery"]["uncovered"]) == 1
    verify_frontier(front, data, universe, **opts)
    changed = deepcopy(front)
    changed["setup_discovery"]["uncovered"] = []
    with pytest.raises(ExecutionContractError):
        verify_frontier(changed, data, universe, **opts)


def test_calendar_sources_and_tape_replay(monkeypatch):
    now = datetime.now(timezone.utc)
    ctx = {"portfolio_state": {"positions": [{"ticker": "PG"}], "pending": [{"ticker": "KO"}]},
           "watchlist": [SimpleNamespace(ticker="K", entry_template=""),
                         SimpleNamespace(ticker="NVDA", entry_template="B")],
           "event_calendar": SimpleNamespace(to_dict=lambda: {"earnings": {"KO": "2026-12-16"}})}
    req = cal.request_for(ctx, now)
    assert req["symbols"] == ["PG", "NVDA"]
    evidence = {"ticker": "PG", "as_of": now.isoformat(), "status": "observed",
                "dates": [(now + timedelta(days=d)).date().isoformat() for d in (6, 11)]}

    def interrupted(*args, **kwargs):
        assert kwargs["timeout"] == 45 and "LLM_API_KEY" not in kwargs["env"]
        raise subprocess.TimeoutExpired("calendar", 45, output=(json.dumps(evidence) + "\n{").encode())

    monkeypatch.setattr(subprocess, "run", interrupted)
    rows = cal.collect(req)
    wf.check_calendar(ctx, now, lambda method, request: rows)
    assert ctx["swing_earnings"]["PG"]["date"] == evidence["dates"][0]
    assert ctx["swing_calendar_status"]["NVDA"] == "timeout"
    assert "NVDA" not in ctx["swing_earnings"]
    assert wf.effective_earnings({"KO": "2026-12-16"}, ctx)["KO"] == "2026-12-16"
    with pytest.raises(ValueError):
        cal.calendar_evidence(req, {"KO": rows["PG"]})
    rows["PG"]["as_of"] = (now - timedelta(minutes=1)).isoformat()
    with pytest.raises(ValueError):
        cal.calendar_evidence(req, rows)


def test_calendar_never_consults_today_for_a_historical_replay():
    assert cal.collect({"symbols": ["F"], "admitted_at": "2025-12-05T04:00:00+00:00"}) == {
        "F": {"status": "outside_window"}}


def test_paper_research_runs_new_rules_before_approval_and_verifies(tmp_path, monkeypatch):
    from dataclasses import asdict
    import main
    from test_intelligence_workflow_v2 import intelligence_fixture
    from trading_system.agent_runtime import frozen_clock
    from trading_system.intelligence_scoring_proof import verify_intelligence_scoring
    from trading_system.paper_proof import verify_paper_execution
    execution, root, args, _, denied, _ = intelligence_fixture(tmp_path, monkeypatch, authoritative=True)
    out = main._daily(args, "yahoo", execution=execution)
    execution.assert_complete()
    assert out.result.raw["swing_policy"] == SWING_POLICY and not denied
    assert out.result.raw["swing_equity"] == 100_000
    assert out.result.sectors and all(s.breadth is None and not s.in_main_pool for s in out.result.sectors)
    json.dumps(asdict(out.result), allow_nan=False)
    admission = {"clock": frozen_clock(execution.admitted_at), "parent": None}
    stages = {row["stage"]: row for line in (root / "events.jsonl").read_text().splitlines()
              if (row := json.loads(line))["kind"] == "end"}
    proof = verify_intelligence_scoring(root, stages, admission)
    assert proof["network_requests"] == 0
    verify_paper_execution(root, admission, asdict(out.result), out.sim_state)
