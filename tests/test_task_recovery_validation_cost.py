"""A recovery pass validates a DAG in proportion to artifacts, not paths."""
from collections import Counter
from contextlib import contextmanager

import pytest

from test_task_work_units import accept, create, unit
from trading_system.tasks import WorkUnitError
from trading_system.tasks import store as store_module


def diamond(tmp_path):
    specs = [unit("a"), unit("b", dependencies=("a",)), unit("c", dependencies=("a",)),
             unit("d", dependencies=("b", "c")), unit("e", dependencies=("b", "c")),
             unit("f", dependencies=("d", "e")), unit("g", dependencies=("d", "e")),
             unit("h", dependencies=("f", "g"))]
    store = create(tmp_path, specs)
    for spec in specs:
        accept(store, store.claim(spec.unit_id, "worker-" + spec.unit_id))
    return store


def test_recovery_does_not_rehash_the_same_shared_dependency_per_path(tmp_path, monkeypatch):
    store = diamond(tmp_path)
    reads, plans = Counter(), []
    original_blob, original_meta = store._read_blob, store._meta
    def blob(ref, schema):
        reads[ref["sha256"]] += 1
        return original_blob(ref, schema)
    def meta(connection, key):
        if key == "plan":
            plans.append(key)
        return original_meta(connection, key)
    monkeypatch.setattr(store, "_read_blob", blob)
    monkeypatch.setattr(store, "_meta", meta)
    assert store.resume_plan()["reusable"] == ["a", "b", "c", "d", "e", "f", "g", "h"]
    assert len(reads) == 8
    assert sum(reads.values()) <= 2 * len(reads), "Recovery work must remain linear in distinct result artifacts"
    assert len(plans) <= 2, "One recovery pass must not repeatedly parse the full graph"


def test_one_join_reuses_its_shared_dependency_verification_within_that_read(tmp_path, monkeypatch):
    store = diamond(tmp_path)
    reads = Counter()
    original = store._read_blob
    def blob(ref, schema):
        reads[ref["sha256"]] += 1
        return original(ref, schema)
    monkeypatch.setattr(store, "_read_blob", blob)
    assert store.read_result("h")["value"] == {"ok": True}
    assert len(reads) == 8
    assert sum(reads.values()) <= 2 * len(reads)


def test_claim_uses_validated_index_without_rehashing_results(tmp_path, monkeypatch):
    store = diamond(tmp_path)
    reads = Counter()
    original = store._read_blob
    def blob(ref, schema):
        reads[ref["sha256"]] += 1
        return original(ref, schema)
    monkeypatch.setattr(store, "_read_blob", blob)
    assert store.claim_ready("no-ready-work") is None
    assert reads == {}


def test_proof_round_projects_original_hashes_once_and_rehashes_each_artifact(tmp_path, monkeypatch):
    documents = ("original-a", "original-b")
    specs = [unit(name, documents=(name,), terminal=(name,)) for name in documents]
    store = create(tmp_path, specs, originals=[{"id": name, "sha256": "1" * 64} for name in documents])
    refs = {name: accept(store, store.claim(name, "worker"),
                        dispositions={name: {"state": "eligible", "reason": "verified"}}) for name in documents}
    expected = {name: store.read_result(name) for name in documents}
    queries = []
    transaction = store._tx

    @contextmanager
    def traced_transaction(*args, **kwargs):
        with transaction(*args, **kwargs) as connection:
            connection.set_trace_callback(queries.append)
            yield connection

    monkeypatch.setattr(store, "_tx", traced_transaction)
    with store.bound_result_reader() as read:
        for name in documents:
            assert read(name) == (refs[name], expected[name])
        (store.root / refs[documents[0]]["path"]).write_bytes(b"tampered")
        with pytest.raises(WorkUnitError, match="artifact is invalid"):
            read(documents[0])
    assert sum("json_each" in query for query in queries) == 1


def test_proof_round_reads_one_coherent_plan_when_another_writer_extends_it(tmp_path):
    store = create(tmp_path)
    accept(store, store.claim("a", "worker"))
    with store.bound_result_reader() as read:
        assert read("a")[1]["value"] == {"ok": True}
        store.extend_plan([unit("new", documents=("original",), terminal=("original",))],
                          originals=[{"id": "original", "sha256": "2" * 64}])
        accept(store, store.claim("new", "worker"),
               dispositions={"original": {"state": "eligible", "reason": "verified"}})
        with pytest.raises(WorkUnitError) as caught:
            read("new")
        assert caught.value.code == "UNIT_MISSING"
    with store.bound_result_reader() as read:
        assert read("new")[1]["document_sha256"] == {"original": "2" * 64}


def test_complete_proof_hashes_each_event_before_reading_the_next(tmp_path, monkeypatch):
    store = diamond(tmp_path)
    transaction = store._tx
    digest = store_module.digest
    hashes = set()

    def observed_digest(value):
        checksum = digest(value)
        hashes.add(checksum)
        return checksum

    class ObservedConnection:
        def __init__(self, connection):
            self.connection = connection

        def execute(self, statement, *args):
            rows = self.connection.execute(statement, *args)
            if statement.startswith("SELECT sequence,payload,event_sha256 FROM events"):
                return self.checked_rows(rows)
            return rows

        @staticmethod
        def checked_rows(rows):
            for row in rows:
                yield row
                assert row["event_sha256"] in hashes

    @contextmanager
    def observed_transaction(*args, **kwargs):
        with transaction(*args, **kwargs) as connection:
            yield ObservedConnection(connection)

    monkeypatch.setattr(store_module, "digest", observed_digest)
    monkeypatch.setattr(store, "_tx", observed_transaction)
    verified = store.verify()
    assert verified["event_count"] > verified["unit_count"] == 8
    assert store.read_result("h")["value"] == {"ok": True}
