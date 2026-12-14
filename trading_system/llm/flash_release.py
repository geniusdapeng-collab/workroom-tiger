"""Official Flash alias observations, keyed by the trusted frozen counter.

Release names are local evidence metadata, never request IDs or a claim that
the provider pins the rolling alias. A replay must not re-label an old run.
"""
from .model_budget import COUNTER_ID, FLASH1017_COUNTER_ID, LEGACY_COUNTER_ID, TokenBudgetError

RELEASE = "DeepSeek-V4.1-Flash-1214"
PREVIOUS_RELEASE = "DeepSeek-V4.1-Flash-1017"


def release_for_counter(counter_id: str) -> str:
    if counter_id == COUNTER_ID:
        return RELEASE
    if counter_id in (FLASH1017_COUNTER_ID, LEGACY_COUNTER_ID):
        return PREVIOUS_RELEASE
    raise TokenBudgetError("COUNTER_UNVERIFIED")


def release_metadata(counter_id: str) -> dict[str, str]:
    """Reconstruct exactly the mapping and prompt source sealed at admission."""
    from . import provider_prompt as prompt

    current = release_for_counter(counter_id) == RELEASE
    fields = {
        "release": RELEASE if current else PREVIOUS_RELEASE,
        "model_mapping_url": ("https://api-docs.deepseek.com/zh-cn/updates/" if current
                              else "https://api-docs.deepseek.com/quick_start/pricing/"),
        "model_mapping_observed_date": "2026-12-14" if current else "2026-10-26",
    }
    if counter_id != LEGACY_COUNTER_ID:
        fields.update(
            prompt_formatter_sha256=prompt.ENCODER_SHA256 if current else prompt.FLASH1017_ENCODER_SHA256,
            prompt_formatter_source_revision=prompt.SOURCE_REVISION if current else prompt.FLASH1017_SOURCE_REVISION,
            prompt_formatter_source_url=prompt.SOURCE_URL if current else prompt.FLASH1017_SOURCE_URL,
        )
    return fields
