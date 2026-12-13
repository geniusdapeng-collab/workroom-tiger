"""Bind the US intelligence worker and its verifier to one paper strategy."""
from __future__ import annotations

import math

from . import swing_calendar
from .paper_ledger import PaperObservations
from .short_swing import SWING_POLICY
from .simulator import preview_account


def paper_inputs(context, admitted_at):
    """Use only completed cash bars frozen during data.prepare, including for D3."""
    market = context["market_data"]
    frames = {**market["sector_etfs"], **market["stock_ohlcv"]}
    paper = PaperObservations(admitted_at, frames.get)
    paper.earnings_dates = dict(context["event_calendar"].to_dict()["earnings"])
    return frames, paper


def prepare_budget(context, admitted_at):
    context["swing_policy"] = SWING_POLICY
    frames, observations = paper_inputs(context, admitted_at)
    preview = preview_account(context["portfolio_state"], context["trade_date"], observations)
    equity = preview["equity_curve"][-1]["equity"]
    if not math.isfinite(equity) or equity <= 0:
        raise ValueError("Paper account has no usable valuation")
    context.update(portfolio_state=preview, swing_equity=equity)
    return frames


def check_calendar(context, admitted_at, obtain):
    request = swing_calendar.request_for(context, admitted_at)
    observed = obtain(swing_calendar.METHOD, request)
    evidence = swing_calendar.calendar_evidence(request, observed)
    context.update(swing_earnings=evidence,
                   swing_calendar_status={key: row["status"] for key, row in observed.items()})


def disclosure(context):
    return {name: context[name] for name in (
        "swing_policy", "swing_market", "swing_breadth", "swing_equity",
        "swing_earnings", "swing_calendar_status")}


def effective_earnings(overlay, raw):
    mapped = {symbol: row["date"] for symbol, row in raw.get("swing_earnings", {}).items()}
    return {**mapped, **overlay}
