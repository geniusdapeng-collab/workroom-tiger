"""Bounded read-only Yahoo calendar lookup for the paper research worker.

Use the earliest day in the provider's announced/estimated range. A date
without a time never establishes that an announcement is after the close.
The child process has a fixed wall deadline and receives no model secrets.
"""
from __future__ import annotations

from datetime import date, datetime, timedelta, timezone
import json
import os
from pathlib import Path
import re
import subprocess
import sys

# The parent recovery journal reuses provider observations only when the
# stage, ordinal, method and exact request match within the same admission.
METHOD = "provider.yahoo.earnings_calendar"
LIMIT = 16
TIMEOUT = 45


def request_for(context, admitted_at):
    state = context["portfolio_state"]
    held = [r["ticker"] for kind in ("positions", "pending") for r in state[kind]]
    shaped = [r.ticker for r in context["watchlist"] if r.entry_template in ("A", "B", "C")]
    overlay = context["event_calendar"].to_dict()["earnings"]
    symbols = list(dict.fromkeys(held + shaped))
    if any(not isinstance(s, str) or not re.fullmatch(r"[A-Z0-9][A-Z0-9.-]{0,14}", s) for s in symbols):
        raise ValueError("Invalid calendar symbol")
    return {"symbols": [s for s in symbols if s not in overlay][:LIMIT],
            "admitted_at": admitted_at.astimezone(timezone.utc).isoformat(),
            "timezone": "America/New_York", "source": "yahoo.calendarEvents", "timeout": TIMEOUT}


def _run_child(symbols):
    import yfinance as yf
    yf.set_tz_cache_location(str(Path.cwd() / "cache" / "yfinance"))
    for ticker in symbols:
        try:
            days = yf.Ticker(ticker).calendar.get("Earnings Date", [])
            if (not isinstance(days, list) or not days or len(days) > 2
                    or any(type(day) is not date for day in days)):
                row = {"status": "unavailable"}
            else:
                row = {"status": "observed", "dates": sorted(day.isoformat() for day in days)}
        except Exception as exc:
            # Third-party exceptions can contain full transport details.
            row = {"status": "provider_error", "error": type(exc).__name__}
        print(json.dumps({"ticker": ticker, "as_of": datetime.now(timezone.utc).isoformat(), **row}), flush=True)


def collect(request):
    symbols = request["symbols"]
    if not symbols:
        return {}
    start = datetime.fromisoformat(request["admitted_at"])
    if not start <= datetime.now(timezone.utc) <= start + timedelta(hours=2):
        return {s: {"status": "outside_window"} for s in symbols}
    env = {k: os.environ[k] for k in ("PATH", "HOME", "TMPDIR", "SSL_CERT_FILE", "LANG")
           if k in os.environ}
    env.update(TZ=request["timezone"])
    try:
        result = subprocess.run([sys.executable, "-I", "-B", str(Path(__file__).resolve()), *symbols],
                                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=TIMEOUT, env=env)
        content, failed = result.stdout, "provider_error" if result.returncode else "unavailable"
    except subprocess.TimeoutExpired as exc:
        content, failed = exc.stdout or b"", "timeout"
    except OSError:
        content, failed = b"", "launch_error"
    rows = {s: {"status": failed} for s in symbols}
    for line in content.splitlines():
        try:
            item = json.loads(line)
        except (ValueError, UnicodeError):
            continue  # Incomplete last row at timeout is already marked as missing.
        if isinstance(item, dict) and item.get("ticker") in rows:
            rows[item.pop("ticker")] = item
    return rows


def calendar_evidence(request, observations):
    from .agent_evidence import digest, json_bytes

    if not isinstance(observations, dict) or set(observations) != set(request["symbols"]):
        raise ValueError("Calendar observation scope differs")
    start = datetime.fromisoformat(request["admitted_at"])
    evidence = {}
    for ticker, row in observations.items():
        if row.get("status") != "observed":
            if row.get("status") not in ("timeout", "launch_error", "outside_window", "provider_error", "unavailable"):
                raise ValueError("Unrecognized calendar status")
            continue
        days = row["dates"]
        instant = datetime.fromisoformat(row["as_of"])
        if (not start <= instant <= start + timedelta(hours=2) or not isinstance(days, list)
                or not 1 <= len(days) <= 2 or sorted(days) != days
                or any(date.fromisoformat(day).isoformat() != day for day in days)):
            raise ValueError("Invalid calendar observation")
        if date.fromisoformat(days[0]) > start.date() + timedelta(days=125):
            continue
        evidence[ticker] = {"date": days[0], "timing": "unknown", "as_of": row["as_of"],
                            "source_id": "yahoo.calendarEvents:" + digest(json_bytes([ticker, row])),
                            "range": days}
    return evidence


if __name__ == "__main__":
    _run_child(sys.argv[1:1 + LIMIT])
