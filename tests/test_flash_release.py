"""The API alias rolls; old, verified admissions must remain byte-compatible."""
import pytest

from trading_system import agent_runtime as runtime
from trading_system.agent_evidence import digest, json_bytes
from trading_system.llm import deepseek_required as provider, model_budget as budget
from trading_system.llm.flash_release import release_for_counter, release_metadata

LATEST = "DeepSeek-V4.1-Flash-1214"
HISTORICAL = "DeepSeek-V4.1-Flash-1017"


@pytest.mark.parametrize("profile", sorted(runtime.SUPPORTED_PROFILES - {runtime.PROFILE, runtime.ACTIVE_PROFILE}))
def test_new_admission_and_replay_use_separate_release_contracts(profile, monkeypatch):
    monkeypatch.setenv("LLM_MODEL", HISTORICAL)
    spec = runtime.policy_manifest(profile)
    current = spec["model_contract"]
    assert current["model"] == provider.MODEL == "deepseek-flash"
    assert current["release"] == provider.RELEASE == LATEST
    assert current["model_mapping_observed_date"] == "2026-12-14"
    assert current["release_binding"] == "official-current-alias-mapping"
    assert current["counter_id"] == budget.COUNTER_ID
    assert "Flash-1214/resolve/" in current["prompt_formatter_source_url"]
    assert all("1017" not in line for line in spec["limitations"])
    old = runtime.policy_manifest(profile, model_counter_id=budget.FLASH1017_COUNTER_ID)
    previous = old["model_contract"]
    assert previous["model"] == current["model"]
    assert previous["release"] == HISTORICAL
    # Model-contract digests taken from the pre-upgrade Git trees.
    expected = ("0b31ced8180cab16d2e3edb5e424b20e164d6c839e33e754fd9b1462981cd163"
                if profile == runtime.REQUIRED_PROFILE
                else "6f6a0e29ed65916d30527db59601e8767fb6b70c5753807147e037b600542342")
    assert digest(json_bytes(previous)) == expected
    if profile in {runtime.REQUIRED_PROFILE, runtime.INTELLIGENCE_PROFILE}:
        assert digest(json_bytes(old)) == (
            "23275f1cfcc86412d6e8738e71d2e47264925dcfe1042e061fe5be04ef41d047"
            if profile == runtime.REQUIRED_PROFILE else
            "7f091dae5181c8b08894e76c43242488f994b01f4254f70f839b84c77b5249f6"
        )
    assert spec["execution"] == old["execution"]
    assert current["thinking_policy"] == previous["thinking_policy"]


def test_legacy_and_unknown_counters_do_not_select_current_release():
    assert release_for_counter(budget.LEGACY_COUNTER_ID) == HISTORICAL
    assert "prompt_formatter_sha256" not in release_metadata(budget.LEGACY_COUNTER_ID)
    for unknown in ("", "deepseek-flash", LATEST, HISTORICAL, None):
        with pytest.raises(budget.TokenBudgetError, match="COUNTER_UNVERIFIED"):
            release_metadata(unknown)
