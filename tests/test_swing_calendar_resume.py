"""Same-admission recovery of completed calendar observations, offline."""
from datetime import datetime, timedelta
from types import SimpleNamespace

import pytest

from test_research_parent_resume import parent_context, prepared_parent
from trading_system import research_resume, swing_workflow
from trading_system.agent_evidence import EvidenceInvalid
from trading_system.research_replay import read_io_journal


def _calendar(execution, admission, symbol, callback):
    admitted = datetime.fromisoformat(admission["clock"]["admitted_at_utc"])
    context = {"portfolio_state": {"positions": [{"ticker": symbol}], "pending": []},
               "watchlist": [], "event_calendar": SimpleNamespace(to_dict=lambda: {"earnings": {}})}
    swing_workflow.check_calendar(context, admitted, lambda method, request:
        execution.call_io(method, request, lambda: callback(request)))
    return context["swing_earnings"], context["swing_calendar_status"]


def _interrupted_calendar(tmp_path):
    # Exercise the real parent I/O journal using its first stage only. The
    # scoring proof separately tests full risk-stage ordering and binding.
    _, run, admission, policy = prepared_parent(tmp_path)
    execution = parent_context(run, admission, policy)

    def original(request):
        assert request["symbols"] == ["MU"]
        instant = datetime.fromisoformat(request["admitted_at"])
        return {"MU": {"status": "observed", "as_of": instant.isoformat(),
                       "dates": [(instant.date() + timedelta(days=12)).isoformat()]}}

    with pytest.raises(RuntimeError, match="Interrupted after calendar"):
        with execution.step("daily.preflight", {}):
            evidence = _calendar(execution, admission, "MU", original)
            assert "MU" in evidence[0]
            execution.call_io("file.read_json", {}, lambda: {"old": True})
            raise RuntimeError("Interrupted after calendar")
    research_resume.prepare_resume(run, admission, policy, stopped_verifier=lambda: None)
    return run, admission, policy, evidence


@pytest.mark.parametrize("symbol", ["MU", "AMD"])
def test_calendar_replay_is_bound_to_the_exact_original_request(tmp_path, symbol):
    run, admission, policy, original = _interrupted_calendar(tmp_path)
    restored = parent_context(run, admission, policy)

    def fresh(request):
        assert request["symbols"] == ["AMD"], "Completed observation fetched a second time"
        return {"AMD": {"status": "timeout"}}

    with restored.step("daily.preflight", {}) as stage:
        observed = _calendar(restored, admission, symbol, fresh)
        assert observed == (original if symbol == "MU" else ({}, {"AMD": "timeout"}))
        assert restored.call_io("file.read_json", {}, lambda: {"new": True}) == {"new": True}
        stage.output(observed)
    completed = [row for row in read_io_journal(run, 2) if row["kind"] == "end"]
    if symbol == "MU":
        assert completed[0]["reused_from"]["parent_attempt"] == 1
    else:
        assert completed[0]["reused_from"] is None
    assert completed[1]["reused_from"] is None


def test_bad_calendar_checkpoint_rejects_recovery(tmp_path):
    run, admission, policy, _ = _interrupted_calendar(tmp_path)
    first = read_io_journal(run, 1)[1]
    (run / first["output_ref"]["path"]).write_bytes(b"{}")
    with pytest.raises(EvidenceInvalid) as caught:
        parent_context(run, admission, policy)
    assert caught.value.code == "EVIDENCE_HASH_MISMATCH"
