"""Point-in-time inputs for the US short-swing paper strategy.

The runner selects the policy. A setup is just a dated observation. Neither
a detected setup nor a score can issue an order or replace model approval.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import date
from functools import lru_cache
import hashlib
import math

import numpy as np
import pandas as pd

from . import config
from .chains import mainline_tickers
from .indicators import true_range
from .market_close import next_scheduled_close, scheduled_open

SWING_POLICY = "us-short-swing-v1"
# Legacy WFA changes OPEN_LONG and SHS_MAIN_POOL in place. These versioned
# thresholds are part of the paper policy and must survive same-process replay.
STANDARD_MRS = 6.0
MAIN_SHS = 7.5
STANDARD_TSS = 7.2
HOLD_DAYS = 5
MIN_ROOM_R = 1.0
MIN_MEMBERS = 5
MIN_COVERAGE = 0.60
MAX_ROOM_RANK = 2.0
PRICE_COLUMNS = ("Open", "High", "Low", "Close", "Volume")


def enabled(context: dict) -> bool:
    return context.get("swing_policy") == SWING_POLICY


def finite(value) -> bool:
    return (isinstance(value, (int, float)) and not isinstance(value, bool)
            and math.isfinite(value))


@lru_cache(maxsize=64)
def _consecutive(days: tuple[date, ...]) -> bool:
    return (all(scheduled_open(day) is not None for day in days)
            and all(next_scheduled_close(a).date() == b for a, b in zip(days, days[1:])))


def valid_history(frame: pd.DataFrame, *, session: date | None = None) -> bool:
    """A holiday is allowed. A skipped exchange session, stale close or bad bar is not."""
    if (not isinstance(frame, pd.DataFrame) or len(frame) < config.SCAN_MIN_HISTORY_DAYS
            or not frame.columns.is_unique or not set(PRICE_COLUMNS) <= set(frame.columns)
            or not isinstance(frame.index, pd.DatetimeIndex) or frame.index.hasnans
            or frame.index.tz is not None or not frame.index.is_monotonic_increasing
            or not frame.index.is_unique or not frame.index.equals(frame.index.normalize())):
        return False
    window = frame.iloc[-config.SCAN_MIN_HISTORY_DAYS:]
    if session is not None and window.index[-1].date() != session:
        return False
    if not _consecutive(tuple(window.index.date)):
        return False
    values = window.loc[:, list(PRICE_COLUMNS)]
    if any(dtype.kind not in "iuf" for dtype in values.dtypes):
        return False
    data = values.to_numpy(dtype=float, na_value=np.nan)
    o, h, low, c, _ = data.T
    return bool(np.isfinite(data).all() and (data > 0).all()
                and (low <= np.minimum(o, c)).all() and (np.maximum(o, c) <= h).all())


@dataclass(frozen=True)
class Setup:
    template: str
    anchor_date: str
    confirmation_date: str
    key_level: float
    stop_price: float
    facts: dict


def detect_setup(frame: pd.DataFrame) -> Setup | None:
    """Detect A, B, C in priority order using completed US cash bars only."""
    if not valid_history(frame):
        return None
    frame = frame.iloc[-config.SCAN_MIN_HISTORY_DAYS:]
    _, high, low, close, vol = frame.loc[:, list(PRICE_COLUMNS)].to_numpy(dtype=float).T
    tr = true_range(frame).to_numpy(dtype=float)
    t = len(frame) - 1
    atr14 = float(tr[-14:].mean())
    if (close[t] < config.SCAN_MIN_PRICE or high[t] <= low[t]
            or (close[-20:] * vol[-20:]).mean() < config.SCAN_MIN_ADV_USD
            or not 0 < atr14 / close[t] <= config.SCAN_MAX_ATR_PCT):
        return None

    def day(i):
        return frame.index[i].date().isoformat()

    def ratio(i):
        return float(vol[i] / vol[i - 20:i].mean())

    def ma(n, i=t):
        return float(close[i + 1 - n:i + 1].mean())

    def setup(kind, anchor, key, invalid, **facts):
        # Round toward the entry so serialization cannot widen the stop.
        stop = math.ceil((invalid - 0.1 * atr14) * 10_000) / 10_000
        if 0 < stop < key < close[t]:
            return Setup(kind, day(anchor), day(t), float(key), stop,
                         {"atr14": atr14, "close": float(close[t]), **facts})
        return None

    # A. Pin the pre-breakout high. A subsequent recovery cannot reset it.
    for anchor in range(t - 2, t - 6, -1):
        key = high[anchor - 20:anchor].max()
        if close[anchor] <= key or ratio(anchor) < 1.5 or low[anchor + 1:].min() < key:
            continue
        width = tr[anchor - 13:anchor + 1].mean()
        retest = next((j for j in range(anchor + 1, t)
                       if low[j] <= key + width and ratio(j) <= 0.90), None)
        if retest is None:
            continue
        first = next((j for j in range(retest + 1, t + 1) if close[j] > high[j - 1]), None)
        if first == t:
            return setup("A", anchor, key, key, retest_date=day(retest),
                         burst_volume_ratio=ratio(anchor), retest_volume_ratio=ratio(retest),
                         retest_distance_atr=float((low[retest] - key) / width) if width else 0.0,
                         sessions_after_retest=t - retest)

    # B. Neither the burst itself nor its volatility enters yesterday's base.
    key = high[t - 20:t].max()
    width = tr[t - 50:t].mean()
    contraction = float(tr[t - 14:t].mean() / width) if width > 0 else 0.0
    vol_ratio = float(vol[t - 5:t].mean() / vol[t - 20:t].mean())
    location = float((close[t] - low[t]) / (high[t] - low[t]))
    if (0 < contraction <= 0.85 and vol_ratio <= 0.95 and ma(20, t - 1) > ma(20, t - 6)
            and close[t] > key and ratio(t) >= 1.5 and close[t] >= low[t] + 0.70 * (high[t] - low[t])):
        return setup("B", t, key, low[t], prior_contraction=contraction,
                     prior_volume_ratio=vol_ratio, burst_volume_ratio=ratio(t), close_location=location)

    # C. Yesterday must actually have lost the selected rising support.
    quiet = float(vol[t - 3:t].mean() / vol[t - 20:t].mean())
    if (ma(20) > ma(50) > ma(50, t - 20) and low[t] >= low[t - 1] and quiet <= 0.95):
        for n in (10, 20):
            support = ma(n)
            if (support > ma(n, t - 5) and close[t - 1] <= ma(n, t - 1)
                    and close[t] > max(support, ma(20), high[t - 1])):
                return setup("C", t - 1, support, low[-4:].min(), support_days=n,
                             support_return_5=support / ma(n, t - 5) - 1,
                             prior_volume_ratio=quiet, low_4=float(low[-4:].min()))
    return None


def resistance(frame: pd.DataFrame) -> dict | None:
    """Nearest unbroken pivot high confirmed on or before this close."""
    last = frame.iloc[-252:]
    highs = last["High"].to_numpy(dtype=float)
    closes = last["Close"].to_numpy(dtype=float)
    candidates = [i for i in range(2, len(highs) - 2)
                  if highs[i] > closes[-1] and highs[i] > max(highs[i - 2:i])
                  and highs[i] > max(highs[i + 1:i + 3])
                  and highs[i] >= closes[i + 1:].max()]
    if not candidates:
        return None
    idx = min(candidates, key=lambda i: (highs[i], -i))
    return {"resistance": float(highs[idx]), "resistance_source": "unbroken_pivot_2x2_252",
            "resistance_date": last.index[idx].date().isoformat(),
            "resistance_confirmed": last.index[idx + 2].date().isoformat()}


def sector_coverage(etf: str, universe: dict, benchmark: pd.Series) -> dict:
    """Reviewed theme basket, not inferred index holdings or a universe fallback."""
    members = sorted(mainline_tickers([etf]))
    window = benchmark.index[-53:]
    above, changes, prior = {}, {}, 0
    for symbol in members:
        series = universe.get(symbol)
        if series is None or len(window) != 53 or not series.index[-53:].equals(window):
            continue
        prices = series.iloc[-53:].to_numpy(dtype=float, na_value=np.nan)
        if not np.isfinite(prices).all() or (prices <= 0).any():
            continue
        above[symbol] = bool(prices[-1] > prices[-50:].mean())
        prior += int(prices[-4] > prices[:50].mean())
        changes[symbol] = float(prices[-1] / prices[-4] - 1)
    n = len(above)
    count = sum(above.values())
    leader = max(changes, key=changes.get) if changes else None
    return {"source": "tiger_thematic_chain", "benchmark": config.BENCHMARK,
            "members_sha256": hashlib.sha256(",".join(members).encode()).hexdigest(),
            "registered": len(members), "available": n, "above": count,
            "reliable": n >= MIN_MEMBERS and n >= MIN_COVERAGE * len(members),
            "breadth": 100 * count / n if n else None,
            "change_3d_pp": 100 * (count - prior) / n if n else None,
            "leader": leader, "without_leader": (
                100 * (count - above[leader]) / (n - 1) if n > 1 else None),
            "member_above": above}


def select_sectors(sectors, market: float, coverage: dict) -> None:
    """Select only reviewed main themes. A single secondary theme is watch-only."""
    left = 1 if market < STANDARD_MRS else config.MAIN_POOL_MAX
    secondary = True
    for row in sectors:
        row.in_main_pool = row.in_sub_pool = False
        quality = coverage[row.etf]
        if not quality["reliable"]:
            continue
        if (left and row.shs >= MAIN_SHS and finite(row.breadth) and row.breadth >= config.BREADTH_HEALTHY
                and all(finite(row.factors.get(k)) for k in ("macro", "flow", "narr"))):
            row.in_main_pool = True
            left -= 1
        elif secondary and config.SHS_SUB_POOL <= row.shs < MAIN_SHS:
            row.in_sub_pool = True
            secondary = False


def chain_risk(groups: list[str], signals: list[dict]) -> str | None:
    """Evaluate the original per-subchain evidence before any bonus folding."""
    direct = {key.removeprefix("tech:") for key in groups if key.startswith("tech:")}
    assessed = set()
    for signal in signals:
        cid = signal.get("chain_id")
        if cid not in direct and signal.get("main_chain") not in groups:
            continue
        severity = [signal.get("known_alert_level"), signal.get("risk_level"),
                    *(alert.get("severity") for alert in signal.get("alerts", []))]
        if any(finite(v) and v >= 8 for v in severity):
            return "severe_chain_risk"
        if (signal.get("risk_assessment_status") == "assessed"
                and finite(signal.get("risk_level")) and signal.get("risk_evidence_ids")):
            assessed.add(cid)
    return None if direct <= assessed else "chain_risk_unknown"
