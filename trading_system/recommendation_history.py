"""Daily research cohorts, with dated close observations independent of later selection."""
from __future__ import annotations

from datetime import date, timedelta
import fcntl
import logging
import math
from pathlib import Path

from .ledger_io import read_json_strict, write_json_atomic
from .markets.registry import get_market

log = logging.getLogger(__name__)
HISTORY_FILE = "recommendations-v1.json"


def sessions(day, market, direction):
    current = date.fromisoformat(day)
    spec = get_market(market)
    result = []
    while len(result) < 6:
        if market == "us" and 2024 <= current.year <= 2028:
            from .market_close import scheduled_open
            trading = scheduled_open(current) is not None
        else:
            trading = spec.is_trading_day(current)
        if trading:
            result.append(current.isoformat())
        current += timedelta(days=direction)
    return result


def close_series(frame, cutoff):
    """Use the source's own session labels. Never substitute a nearby close."""
    if frame is None or "Close" not in frame:
        return {}
    values = {}
    for stamp, value in frame["Close"].dropna().items():
        day = stamp.date().isoformat()
        if day <= cutoff and value is not None:
            close = float(value)
            if math.isfinite(close) and close > 0:
                values[day] = close
    return values


def prior_public_cohorts(run, recent):
    """Import only actual historical recommendations from committed, receipt-bound runs."""
    from hashlib import sha256
    import json
    import re
    from .agent_evidence import verify_ref

    cohorts = {}
    current = read_json_strict(run / "admission.json").get("parent")
    seen = set()
    while current:
        run_id = current["run_id"]
        if run_id in seen:
            raise ValueError("Cycle in historical run receipts")
        seen.add(run_id)
        if not re.fullmatch(r"run-[a-f0-9]{32}", run_id):
            raise ValueError("Invalid historical run identity")
        root = run.parent / run_id
        content = (root / "receipt.json").read_bytes()
        if sha256(content).hexdigest() != current["receipt_sha256"]:
            raise ValueError("Historical recommendation receipt differs")
        receipt = json.loads(content)
        if receipt["run_id"] != run_id:
            raise ValueError("Historical receipt belongs to another run")
        current = receipt["parent"]
        for ref in receipt["artifacts"]:
            if not re.fullmatch(r"work/reports/result_[0-9]{8}\.json", ref["path"]):
                continue
            report = json.loads(verify_ref(root, ref))
            raw = report["raw"]
            day = (raw.get("freshness", {}).get("market_close") or {}).get("session") or report["trade_date"]
            if day < recent[0]:
                return cohorts
            if day not in recent[:-1] or day in cohorts:
                continue
            decisions = raw.get("execution_decisions", [])
            if raw.get("synthetic") or not raw.get("model", {}).get("all_required_completed"):
                continue
            stocks = {}
            for row in decisions:
                points = {m["as_of"]: m["close"] for m in row.get("market_evidence", [])
                          if m.get("symbol") == row["symbol"] and m.get("as_of") == day
                          and isinstance(m.get("close"), (int, float)) and m["close"] > 0}
                stocks[row["symbol"]] = points
            cohorts[day] = stocks
    return cohorts


def update(result, directory, provider=None, *, run=None):
    from .report import model_instructions
    from .selection_opinions import selection_opinions

    raw = result.raw
    market = (raw.get("market") or {}).get("market_id", "us")
    day = ((raw.get("freshness") or {}).get("market_close") or {}).get("session") or (
        raw.get("freshness") or {}).get("benchmark_last_bar") or result.trade_date
    recent = list(reversed(sessions(day, market, -1)))
    day = recent[-1]
    symbols = [r["symbol"] for r in selection_opinions(result, None, model_instructions(raw))]
    dirname = Path(directory)
    dirname.mkdir(parents=True, exist_ok=True)
    filename = HISTORY_FILE if market == "us" else f"recommendations-{market}-v1.json"
    path = dirname / filename
    with (dirname / (filename + ".lock")).open("a") as guard:
        fcntl.flock(guard, fcntl.LOCK_EX)
        cohorts = (read_json_strict(path) if path.exists() else
                   prior_public_cohorts(run, recent) if run is not None else {})
        # The list originally published for a date remains attached to that date.
        cohorts.setdefault(day, {s: {} for s in symbols})
        prices = raw.pop("selection_price_window", {})
        active = {s for start, rows in cohorts.items() if start <= day
                  for s, points in rows.items() if len(points) < 6}
        wanted = set(symbols) | active
        required_days = {s: set(recent) if s in symbols else set() for s in wanted}
        for start, rows in cohorts.items():
            if start <= day:
                due = [d for d in sessions(start, market, 1) if d <= day]
                for symbol, stored in rows.items():
                    if symbol in required_days:
                        required_days[symbol].update(d for d in due if d not in stored)
        for symbol, required in required_days.items():
            available = prices.setdefault(symbol, {})
            if provider is not None and required.difference(available):
                from .pipeline import ProviderDataError, _single_with_fallback
                try:
                    frame = _single_with_fallback(provider, "ohlcv", symbol, days=400)
                except ProviderDataError as exc:
                    log.warning("Recommendation closes unavailable for %s: %s", symbol, type(exc).__name__)
                else:
                    available.update(close_series(frame, day))
        for start, rows in cohorts.items():
            if start > day:
                continue
            dates = sessions(start, market, 1)
            for symbol, stored in rows.items():
                if len(stored) < 6:
                    for d in dates:
                        if d <= day and d in prices.get(symbol, {}):
                            stored[d] = prices[symbol][d]
        write_json_atomic(path, cohorts)
        raw["recommendations"] = {
            "session": day, "sessions": recent,
            "current": {s: {"closes": {d: prices[s][d] for d in recent if d in prices[s]},
                            "prior": [d for d in recent[:-1] if s in cohorts.get(d, {})]}
                        for s in symbols},
            "history": {d: {"sessions": [x for x in sessions(d, market, 1) if x <= day],
                            "stocks": {s: {x: v for x, v in p.items() if x <= day}
                                      for s, p in cohorts[d].items()}}
                        for d in reversed(recent[:-1]) if d in cohorts},
        }
