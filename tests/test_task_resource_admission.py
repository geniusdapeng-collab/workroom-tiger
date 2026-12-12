"""Task resource limits constrain actual concurrently executing local handlers."""
from threading import Event, Lock

import pytest

from test_task_work_units import accept, create, unit, valid
from trading_system.tasks import Coordinator, UnitResult, WorkUnitError


def test_weighted_tokens_and_memory_allow_only_work_that_fits_then_release(tmp_path):
    store = create(tmp_path, [unit(name, inputs={"tokens": tokens, "memory_bytes": memory})
                              for name, tokens, memory in [("a", 6, 40), ("b", 5, 10), ("c", 4, 60)]])
    store.busy_timeout_ms = 5000
    entered, release = Event(), Event()
    running, peak, lock = [], [{"tokens": 0, "memory_bytes": 0}], Lock()
    coordinator = Coordinator(store, max_workers=4,
        resource_capacity={"tokens": 10, "memory_bytes": 100}, resource_cost=lambda spec: spec.inputs)
    def handler(context):
        with lock:
            running.append(context.lease.unit_id)
            current = {name: sum(store.unit(unit_id)["spec"]["inputs"][name] for unit_id in running)
                       for name in ("tokens", "memory_bytes")}
            peak.append(current)
            if set(running) == {"a", "c"}:
                entered.set()
        assert release.wait(3)
        with lock:
            running.remove(context.lease.unit_id)
        return {"ok": True}
    try:
        coordinator.tick({"extract": handler}, validators={"extract": valid})
        assert entered.wait(2)
        assert store.unit("b")["state"] == "ready"
        assert coordinator.wait(timeout=0)["resources"]["used"] == {"tokens": 10, "memory_bytes": 100}
        release.set()
        result = coordinator.run({"extract": handler}, validators={"extract": valid}, timeout=3)
        assert result["graph_state"] == "completed", [(row["unit_id"], row["state"], row["error_code"]) for row in result["units"]]
        assert result["resources"]["used"] == {"tokens": 0, "memory_bytes": 0}
        assert all(row["tokens"] <= 10 and row["memory_bytes"] <= 100 for row in peak)
    finally:
        release.set()
        coordinator.close()


def test_over_capacity_head_is_failed_without_blocking_later_admissible_work(tmp_path):
    store = create(tmp_path, [unit("a-large", inputs={"tokens": 11}), unit("b-small", inputs={"tokens": 1})])
    sent = []
    coordinator = Coordinator(store, max_workers=4, resource_capacity={"tokens": 10},
                              resource_cost=lambda spec: spec.inputs)
    try:
        result = coordinator.run({"extract": lambda context: sent.append(context.lease.unit_id) or {"ok": True}},
                                 validators={"extract": valid}, timeout=3)
        assert sent == ["b-small"] and result["graph_state"] == "failed"
        assert store.unit("a-large")["error_code"] == "RESOURCE_EXCEEDS_CAPACITY"
        assert result["resources"]["used"] == {"tokens": 0}
    finally:
        coordinator.close()


def test_handler_exception_releases_full_weight_for_next_unit(tmp_path):
    store = create(tmp_path, [unit("a"), unit("b")])
    coordinator = Coordinator(store, max_workers=2, resource_capacity={"memory_bytes": 100},
                              resource_cost=lambda spec: {"memory_bytes": 100})
    seen = []
    def handler(context):
        seen.append(context.lease.unit_id)
        if context.lease.unit_id == "a":
            raise ValueError("TEST_FIXTURE never persisted provider text")
        return {"ok": True}
    try:
        result = coordinator.run({"extract": handler}, validators={"extract": valid}, timeout=3)
        assert seen == ["a", "b"]
        assert store.unit("a")["error_code"] == "UNIT_HANDLER_FAILED"
        assert store.read_result("b")["value"] == {"ok": True}
        assert result["resources"]["used"] == {"memory_bytes": 0}
    finally:
        coordinator.close()


@pytest.mark.parametrize("weighted", [False, True])
def test_provider_balance_stops_new_leases_and_drains_existing_handlers(tmp_path, monkeypatch, weighted):
    from trading_system.redline.model_diagnostics import RequiredModelUnavailable

    store = create(tmp_path, [unit("a-balance"), unit("b-running"), unit("c-ready")])
    running, recorded = Event(), Event()
    original_fail = store.fail

    def fail(lease, code, *, retryable=False):
        original_fail(lease, code, retryable=retryable)
        if code == "MODEL_BALANCE_INSUFFICIENT":
            recorded.set()

    monkeypatch.setattr(store, "fail", fail)
    settings = {"resource_capacity": {"tokens": 2},
                "resource_cost": lambda spec: {"tokens": 1}} if weighted else {}
    coordinator = Coordinator(store, max_workers=2, **settings)

    def handler(context):
        if context.lease.unit_id == "a-balance":
            assert running.wait(3)
            raise RequiredModelUnavailable("HTTP_ERROR", http_status=402)
        if context.lease.unit_id == "b-running":
            running.set()
            assert recorded.wait(3)
            return {"ok": True}
        pytest.fail("balance exhaustion must leave the unclaimed unit ready")

    try:
        result = coordinator.run({"extract": handler}, validators={"extract": valid}, timeout=5)
        assert result["scope_state"] == "failed"
        assert store.unit("a-balance")["error_code"] == "MODEL_BALANCE_INSUFFICIENT"
        assert store.unit("a-balance")["retryable"] == 0
        assert store.read_result("b-running")["value"] == {"ok": True}
        assert store.unit("c-ready")["state"] == "ready"
        assert result["resources"]["used"] == ({"tokens": 0} if weighted else {})
    finally:
        coordinator.close()


def test_provider_balance_latch_is_checked_after_calculating_lease_cost(tmp_path, monkeypatch):
    from trading_system.redline.model_diagnostics import RequiredModelUnavailable

    store = create(tmp_path, [unit("a-balance"), unit("b-planning")])
    planning, recorded = Event(), Event()
    original_fail = store.fail

    def fail(lease, code, *, retryable=False):
        original_fail(lease, code, retryable=retryable)
        if code == "MODEL_BALANCE_INSUFFICIENT":
            recorded.set()

    def cost(spec):
        if spec.unit_id == "b-planning":
            planning.set()
            assert recorded.wait(3)
        return {"tokens": 1}

    def handler(context):
        assert context.lease.unit_id == "a-balance"
        assert planning.wait(3)
        raise RequiredModelUnavailable("HTTP_ERROR", http_status=402)

    monkeypatch.setattr(store, "fail", fail)
    coordinator = Coordinator(store, max_workers=2, resource_capacity={"tokens": 2}, resource_cost=cost)
    try:
        result = coordinator.run({"extract": handler}, validators={"extract": valid}, timeout=5)
        assert recorded.is_set()
        assert store.unit("b-planning")["state"] == "ready"
        assert result["resources"]["used"] == {"tokens": 0}
    finally:
        coordinator.close()


def test_other_provider_http_status_keeps_ready_work_dispatchable(tmp_path):
    from trading_system.redline.model_diagnostics import RequiredModelUnavailable

    store = create(tmp_path, [unit("a-forbidden"), unit("b-ready")])
    coordinator = Coordinator(store, max_workers=1)

    def handler(context):
        if context.lease.unit_id == "a-forbidden":
            raise RequiredModelUnavailable("HTTP_ERROR", http_status=403)
        return {"ok": True}

    try:
        result = coordinator.run({"extract": handler}, validators={"extract": valid}, timeout=5)
        assert result["scope_state"] == "failed"
        assert store.unit("a-forbidden")["error_code"] == "UNIT_HANDLER_FAILED"
        assert store.read_result("b-ready")["value"] == {"ok": True}
    finally:
        coordinator.close()


def test_handler_validation_keeps_only_whitelisted_error_code(tmp_path):
    store = create(tmp_path, [unit("invalid"), unit("opaque")])
    coordinator = Coordinator(store, max_workers=1)
    def handler(context):
        if context.lease.unit_id == "invalid":
            raise ValueError("WORK_ANNOTATION_INVALID:TEST_FIXTURE model text must not persist")
        raise ValueError("TEST_FIXTURE arbitrary implementation detail")
    try:
        result = coordinator.run({"extract": handler}, validators={"extract": valid}, timeout=3)
        assert result["graph_state"] == "failed"
        assert store.unit("invalid")["error_code"] == "WORK_ANNOTATION_INVALID"
        assert store.unit("opaque")["error_code"] == "UNIT_HANDLER_FAILED"
    finally:
        coordinator.close()


def test_transient_store_busy_is_recorded_as_retryable_not_permanent(tmp_path):
    store = create(tmp_path, [unit("busy")])
    coordinator = Coordinator(store, max_workers=1)
    try:
        def handler(context):
            raise WorkUnitError("STORE_BUSY", "TEST_FIXTURE transient SQLite contention")
        result = coordinator.run({"extract": handler}, validators={"extract": valid}, timeout=3)
        row = store.unit("busy")
        assert result["graph_state"] == "failed"
        assert row["error_code"] == "STORE_BUSY" and row["retryable"] == 1
        store.retry_units(["busy"])
        assert store.unit("busy")["state"] == "ready"
    finally:
        coordinator.close()


def test_store_busy_while_planning_resource_cost_is_retryable(tmp_path):
    store = create(tmp_path, [unit("busy-plan")])
    def cost(_spec):
        raise WorkUnitError("STORE_BUSY", "TEST_FIXTURE resource read contention")
    coordinator = Coordinator(store, max_workers=1, resource_capacity={"tokens": 10},
                              resource_cost=cost)
    try:
        coordinator.run({"extract": lambda context: pytest.fail("must not dispatch")},
                        validators={"extract": valid}, timeout=3)
        row = store.unit("busy-plan")
        assert row["error_code"] == "STORE_BUSY" and row["retryable"] == 1
    finally:
        coordinator.close()


def test_saved_infrastructure_failure_can_be_reclassified_only_without_unknown_attempts(tmp_path):
    store = create(tmp_path, [unit("legacy-busy")])
    lease = store.claim_ready("stopped-worker")
    store.fail(lease, "STORE_BUSY", retryable=False)
    assert store.requeue_transient(
        ["legacy-busy"], allowed_codes={"STORE_BUSY"},
        reason="TEST_FIXTURE pre-fix scheduler contention") == ["legacy-busy"]
    assert store.unit("legacy-busy")["state"] == "ready"

    second = create(tmp_path / "second", [unit("unknown")])
    lease = second.claim_ready("stopped-worker")
    attempt = second.begin_attempt(lease, {"TEST_FIXTURE": True}, operation="model.deepseek.chat")
    second.mark_dispatch(lease, attempt.attempt_id)
    second.fail(lease, "ATTEMPT_UNKNOWN", retryable=False)
    with pytest.raises(WorkUnitError) as caught:
        second.requeue_transient(
            ["unknown"], allowed_codes={"ATTEMPT_UNKNOWN"},
            reason="TEST_FIXTURE must reconcile first")
    assert caught.value.code == "ATTEMPT_UNKNOWN"


def test_terminal_unit_result_passes_dispositions_once_through_coordinator(tmp_path):
    store = create(tmp_path, [unit("review", documents=("doc",), terminal=("doc",))],
                   [{"id": "doc", "sha256": "1" * 64}])
    coordinator = Coordinator(store)
    def handler(context):
        return UnitResult({"ok": True}, {"doc": {"state": "irrelevant", "reason": "TEST_FIXTURE independent review"}})
    try:
        assert coordinator.run({"extract": handler}, validators={"extract": valid}, timeout=3)["graph_state"] == "completed"
        assert store.document_dispositions()["irrelevant"] == 1
    finally:
        coordinator.close()


@pytest.mark.parametrize("value", [{"tokens": -1}, {"tokens": True}, {"unknown": 1}, None])
def test_bad_resource_estimate_fails_unit_without_any_handler_effect(tmp_path, value):
    store = create(tmp_path)
    coordinator = Coordinator(store, resource_capacity={"tokens": 10}, resource_cost=lambda spec: value)
    try:
        result = coordinator.run({"extract": lambda context: pytest.fail("must not dispatch")},
                                 validators={"extract": valid}, timeout=3)
        assert result["units"][0]["error_code"] == "RESOURCE_COST_INVALID"
        assert result["resources"]["used"] == {"tokens": 0}
    finally:
        coordinator.close()
