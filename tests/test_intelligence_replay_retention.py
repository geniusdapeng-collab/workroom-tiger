"""Keep frozen input validation eager and large decoded values on demand."""
from pathlib import Path

import pytest

from trading_system import agent_evidence
from trading_system.llm import intelligence_proof, model_budget
from trading_system.redline.execution import daily_stage_contract


@pytest.fixture
def frozen_stages(tmp_path):
    run = tmp_path / ("run-" + "1" * 32)
    run.mkdir()
    (run / "evidence").mkdir()
    agent_evidence.atomic_bytes(
        run, "source/trading_system/llm/model_budget.py",
        Path(model_budget.__file__).read_bytes(),
    )
    evidence = agent_evidence.EvidenceStore(run, run.name)
    inputs, previous = {}, None
    specs = daily_stage_contract(True, intelligence=True)
    for index, spec in enumerate(specs, 1):
        stage = spec["name"]
        inputs[stage] = evidence.snapshot(
            stage=stage, role="input", value={"bound_stage": stage})
        output_ref = evidence.snapshot(stage=stage, role="output", value={
            "schema": "tiger.stage-output.v1", "value": {}, "io_calls": [],
        })
        common = {"stage": stage, "stage_index": index, "input_ref": inputs[stage],
                  "previous_stage_ref": previous, "reason": None, "error_type": None}
        evidence.append_event({**common, "kind": "begin", "status": "running", "output_ref": None})
        evidence.append_event({**common, "kind": "end", "status": "completed", "output_ref": output_ref})
        previous = output_ref
    return run, inputs


def replay(run):
    return intelligence_proof._Replay(run, {"clock": {
        "admitted_at_utc": "2026-11-30T15:27:00+00:00",
        "run_date": "2026-11-30", "market_timezone": "America/New_York",
    }}, None)


def test_input_validation_and_on_demand_read_use_same_frozen_hash(frozen_stages, monkeypatch):
    run, inputs = frozen_stages
    verification_reads, replay_reads = [], []
    read = agent_evidence.read_snapshot

    def count_reads(calls):
        def counted(root, ref, *, run_id, stage, role):
            if role == "input":
                calls.append(stage)
            return read(root, ref, run_id=run_id, stage=stage, role=role)
        return counted

    monkeypatch.setattr(agent_evidence, "read_snapshot", count_reads(verification_reads))
    monkeypatch.setattr(intelligence_proof, "read_snapshot", count_reads(replay_reads))
    proof = replay(run)
    assert verification_reads == list(inputs)
    assert not replay_reads
    assert proof.inputs["layer3.tss"] == {"bound_stage": "layer3.tss"}
    assert replay_reads == ["layer3.tss"]

    changed = "layer2b.chain"
    (run / inputs[changed]["path"]).write_text("{}\n", encoding="utf-8")
    with pytest.raises(agent_evidence.EvidenceInvalid, match="hash mismatch"):
        proof.inputs[changed]
    with pytest.raises(agent_evidence.EvidenceInvalid, match="hash mismatch"):
        replay(run)
