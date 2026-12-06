"""How many individual research decisions to request, independently of buy permission."""
from pathlib import Path

DAILY_RESEARCH_LIMIT = 10


def watch_slots(approved):
    return max(0, DAILY_RESEARCH_LIMIT - len(approved))


def frozen_watch_slots(run, approved):
    # The run owns an immutable, manifest-verified snapshot of its generator.
    if (Path(run) / "source/trading_system/recommendation_scope.py").is_file():
        return watch_slots(approved)
    return 5
