"""Historical paper receipts must keep the calibration chosen at admission."""
from datetime import datetime
from pathlib import Path

import pandas as pd
import pytest

import main
from test_authoritative_paper import execution
from test_model_required_workflow import required_fixture
from trading_system import paper_proof as proof
from trading_system.agent_evidence import (
    EvidenceInvalid, atomic_bytes, atomic_json, digest, file_ref, json_bytes, read_json,
)
from trading_system.agent_runtime import frozen_clock
from trading_system.redline.execution import ExecutionContext
from trading_system.simulator import SimEngine


def source_pair(root, monkeypatch, *, current=False, mixed=False, swing=False, duplicate=False):
    # Inert byte strings stand in for attested files. Never load archived code.
    cal, verifier = b"fixture-v1-calibration", b"fixture-v1-proof"
    monkeypatch.setattr(proof, "_LEGACY_CALIBRATION", digest(cal))
    monkeypatch.setattr(proof, "_LEGACY_PROOF", digest(verifier))
    contents = {proof._CALIBRATION: b"fixture-v2" if current else cal,
                proof._PROOF: b"new" if current or mixed else verifier}
    if swing:
        contents["trading_system/swing_workflow.py"] = b"swing"
    for name, value in contents.items():
        atomic_bytes(root, "source/" + name, value)
    refs = [file_ref(root / "source", name, "application/source") for name in contents]
    if duplicate:
        refs.append(refs[0])
    encoded = json_bytes({"schema": "tiger.source.v1", "tree_sha256": digest(json_bytes(refs)),
                          "files": refs})
    atomic_bytes(root, "source-manifest.json", encoded)
    return {"source_sha256": digest(encoded)}


@pytest.mark.parametrize("alter", ["binding", "bytes", "mixed", "swing", "policy", "duplicate"])
def test_historical_calibration_refuses_unbound_or_mixed_provenance(tmp_path, monkeypatch, alter):
    admission = source_pair(tmp_path, monkeypatch, mixed=alter == "mixed",
                            swing=alter == "swing", duplicate=alter == "duplicate")
    if alter == "binding":
        admission["source_sha256"] = "0" * 64
    elif alter == "bytes":
        atomic_bytes(tmp_path, "source/" + proof._CALIBRATION, b"replacement")
    with pytest.raises((EvidenceInvalid, ValueError)):
        proof._legacy_calibration(tmp_path, admission, alter == "policy")


def test_past_monotonicity_and_entry_day_evidence_are_not_retroactive():
    rows = [dict(date="2026-10-09", ticker=f"T{i}", r=0.0, pnl_usd=.31,
                 status="closed", signal_id=f"S{i}", tss_final=8.,
                 accounting_basis="paper_execution", paper_event_ids={"filled": "f", "closed": "c"})
            for i in range(50)]
    old, previous = proof._paper_calibration(rows, legacy=True)
    new, current = proof._paper_calibration(rows, legacy=False)
    assert not any(item["win"] for item in old) and all(item["win"] for item in new)
    assert previous["monotonic"] is True and current["monotonic"] is None
    assert previous["disclosure"] == "校准样本 50 条（≥50），输出校准曲线点；分数-结果单调性：成立"
    assert "entry_days" not in previous["buckets"][1]
    assert current["buckets"][1]["entry_days"] == 1
    rows[0].update(swing_policy="new", entry_date="2026-10-12")
    with pytest.raises(ValueError, match="swing settlement"):
        proof._paper_calibration(rows, legacy=True)


def test_rounding_boundary_replays_only_with_the_bound_source_pair(tmp_path, monkeypatch):
    original, root, args, provider, denied, _ = required_fixture(tmp_path, monkeypatch)
    admitted = datetime.fromisoformat("2026-10-20T17:00:00-04:00")
    context = ExecutionContext(run_id=original.run_id, run_date=original.run_date,
        paths=original.paths, policy=original.policy, store=original.store,
        admitted_at=admitted, authoritative_paper=True)
    sim_file = context.paths.sim_path
    engine = SimEngine(str(sim_file))
    execution(engine, "2026-10-09T17:00:00-04:00", picks=True)
    frame = pd.DataFrame({"Open": 100., "High": 102., "Low": 99., "Close": 100.71,
                          "Volume": 100_000}, index=pd.bdate_range("2026-10-12", "2026-10-20"))
    execution(engine, "2026-10-12T17:00:00-04:00", frame.iloc[:1])
    atomic_bytes(root, "account-before/sim_portfolio.json", sim_file.read_bytes())
    atomic_json(root, "account-before/journal.json", [])
    real = provider.ohlcv
    monkeypatch.setattr(provider, "ohlcv", lambda ticker, days=400:
                        frame if ticker == "CDW" else real(ticker, days))
    result = main._daily(args, "yahoo", execution=context)
    assert not denied
    report = read_json(root, str(Path(result.report_paths["json"]).relative_to(root)))
    admission = {"clock": frozen_clock(admitted), "parent": None}

    def replay():
        return proof.verify_paper_execution(root, admission, report, result.sim_state)

    journal = read_json(root, "work/reports/journal.json")
    assert [(row["r"], row["pnl_usd"]) for row in journal] == [(0., .31)]
    samples = read_json(root, "work/reports/calibration_samples.json")
    assert samples[0]["win"] is True
    assert replay()["contract"] == proof.CONTRACT
    admission.update(source_pair(root, monkeypatch))
    with pytest.raises(EvidenceInvalid):
        replay()
    samples[0]["win"] = False
    atomic_json(root, "work/reports/calibration_samples.json", samples)
    summary = report["raw"]["calibration"]
    summary["buckets"][1].update(wins=0, win_rate=0.0, wilson=[0.0, 0.7935])
    assert replay()["contract"] == proof.CONTRACT
    admission.update(source_pair(root, monkeypatch, current=True))
    with pytest.raises(EvidenceInvalid):
        replay()
    admission.pop("source_sha256")
    with pytest.raises(EvidenceInvalid):
        replay()
