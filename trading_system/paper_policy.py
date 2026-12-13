"""Signal-time budgets and next-open fills for both strict paper profiles.

The fill calculation consumes only the admitted signal's budget and actual
opening prices. Today's closing research cannot cancel or authorize an earlier
opening fill. Existing positions can drift above limits; no new entry expands
such a breach. Stop budgets do not guarantee execution through a price gap.
"""
from __future__ import annotations

from datetime import date
from copy import deepcopy
import math

from . import config
from .activity import reserved_risk, risk_group, risk_groups
from .calendar import next_trading_day
from .exit_engine import cost_adj_buy, cost_adj_sell
from .market_close import next_scheduled_close, scheduled_open
from .redline.execution import StrictObservationError
from .short_swing import HOLD_DAYS, MIN_ROOM_R, SWING_POLICY


def _positive(value) -> bool:
    return (not isinstance(value, bool) and isinstance(value, (int, float))
            and math.isfinite(value) and value > 0)


def _checked_setup(setup, budget, ticker, chain, sector, stop, reference) -> bool:
    """Bind the setup to the approved ticket and the same cash session window."""
    if not isinstance(setup, dict) or setup.get("policy") != SWING_POLICY:
        return False
    if not all(_positive(setup.get(field)) for field in (
            "stop_price", "key_level", "entry_ceiling", "fee_bps", "resistance",
            "risk_per_share", "room_r")):
        return False
    if (not _positive(reference) or not _positive(stop)
            or setup.get("template") != budget.get("entry_template")
            or setup.get("no_chase") is not True or budget.get("no_chase") is not True
            or setup["entry_ceiling"] != budget.get("entry_ceiling")
            or setup["fee_bps"] != budget.get("entry_friction_bps")
            or budget["signal_adv_usd"] < config.SCAN_MIN_ADV_USD
            or setup["stop_price"] != stop
            or not stop < setup["key_level"] < reference <= setup["entry_ceiling"]
            or setup.get("risk_groups") != risk_groups(ticker, chain, sector)
            or setup["risk_groups"][0] != budget["risk_group"]):
        return False
    try:
        confirmation = date.fromisoformat(setup["confirmation_date"])
        anchor = date.fromisoformat(setup["anchor_date"])
        resistance_day = date.fromisoformat(setup["resistance_date"])
        confirmed = date.fromisoformat(setup["resistance_confirmed"])
        clear = date.fromisoformat(setup["event_clear_to"])
        earnings = date.fromisoformat(setup["earnings_date"])
        if (not all(scheduled_open(day) for day in (confirmation, anchor, resistance_day, confirmed))
                or not resistance_day < confirmed <= confirmation
                or max(anchor, resistance_day) > confirmation
                or confirmation > date.fromisoformat(budget["known_at"])):
            return False
        end = next_scheduled_close(confirmation).date()
        if end.isoformat() != budget["execution_date"] or setup["execution_date"] != budget["execution_date"]:
            return False
        for _ in range(HOLD_DAYS - 1):
            end = next_scheduled_close(end).date()
        if (clear != end or earnings < end or (earnings == end and setup["earnings_timing"] != "after_close")
                or not isinstance(setup.get("earnings_source_id"), str)
                or not setup["earnings_source_id"].strip()):
            return False
    except (KeyError, TypeError, ValueError, StrictObservationError):
        return False
    fee = setup["fee_bps"]
    entry = cost_adj_buy(reference, fee)
    risk = entry - cost_adj_sell(stop, fee)
    room = (cost_adj_sell(setup["resistance"], fee) - entry) / risk
    return (room + 1e-12 >= MIN_ROOM_R
            and math.isclose(setup["risk_per_share"], risk, rel_tol=1e-9)
            and math.isclose(setup["room_r"], room, rel_tol=1e-9))


def freeze_entry_budget(result, pick, *, execution_date: date | None = None) -> dict:
    from .simulator import friction_bps
    raw = result.raw
    limits = raw.get("entry_budget")
    if not isinstance(limits, dict) or limits.get("schema") != "tiger.entry-budget.v1":
        raise ValueError("Activity paper signals require an explicit signal-time budget")
    gross = limits.get("gross_cap")
    if not _positive(gross) or gross > max(row[3] for row in config.MRS_POSITION_CAP):
        raise ValueError("Invalid activity signal gross budget")
    detail = (raw.get("pick_rationale") or {}).get(pick.ticker, {})
    if pick.entry_template not in {"A", "B", "C"}:
        raise ValueError("Strict paper signal has no recognized entry setup")
    setup = detail.get("entry_setup")
    if (not isinstance(setup, dict) or type(setup.get("no_chase")) is not bool
            or (setup["no_chase"] and not _positive(setup.get("entry_ceiling")))):
        raise ValueError("Strict paper signal has no valid no-chase evidence")
    ratio = detail.get("size_ratio")
    if not _positive(ratio) or ratio > 1:
        raise ValueError("Activity signal has no valid risk-size ratio")
    adv = detail.get("signal_adv_usd")
    if isinstance(adv, bool) or not isinstance(adv, (int, float)) or not math.isfinite(adv) or adv < 0:
        raise ValueError("Activity signal has no valid signal-time ADV observation")
    signal_date = date.fromisoformat(result.trade_date)
    budget = {"schema": "tiger.pending-budget.v1", "known_at": signal_date.isoformat(),
            "execution_date": (execution_date or next_trading_day(signal_date)).isoformat(),
            "gross_cap": gross, "single_cap": config.MAX_SINGLE_POSITION_PCT,
            "risk_pct": config.RISK_R_PCT * ratio,
            "group_risk_pct": config.MAX_CHAIN_RISK_PCT,
            "max_positions": config.MAX_PICKS_DEFAULT,
            "risk_group": risk_group(pick.chain, pick.sector), "entry_template": pick.entry_template,
            "no_chase": setup["no_chase"], "entry_ceiling": setup["entry_ceiling"],
            "signal_adv_usd": adv, "entry_friction_bps": friction_bps(adv)}
    if "policy" in setup or raw.get("swing_policy") is not None:
        # A caller or a narrower research policy may approve fewer slots
        # than the global account. Preserve that limit through the opening.
        slots = limits.get("max_positions")
        if type(slots) is not int or not 1 <= slots <= config.MAX_PICKS_DEFAULT:
            raise ValueError("Invalid approved short-swing position limit")
        budget["max_positions"] = slots
        if (raw.get("swing_policy", SWING_POLICY) != SWING_POLICY
                or not _positive(pick.risk_usd)
                or not _checked_setup(setup, budget, pick.ticker, pick.chain, pick.sector,
                                      pick.stop_price, pick.entry_price)):
            raise ValueError("Short swing setup differs from the approved signal")
        budget.update(schema="tiger.pending-budget.v2", entry_setup=deepcopy(setup),
                      approved_risk_usd=pick.risk_usd, approved_shares=pick.shares)
    return budget


def frozen_entry_friction(pending: dict) -> float | None:
    """Only signal-time volume/close can select an opening cost tier."""
    from .simulator import friction_bps
    budget = pending.get("entry_budget")
    if not isinstance(budget, dict):
        return None
    adv, bps = budget.get("signal_adv_usd"), budget.get("entry_friction_bps")
    if (isinstance(adv, bool) or not isinstance(adv, (int, float))
            or not math.isfinite(adv) or adv < 0 or isinstance(bps, bool)
            or not isinstance(bps, (int, float)) or not math.isfinite(bps)
            or bps != friction_bps(adv)):
        return None
    return bps


def opening_allocation(state: dict, pending: dict, bar, bar_date: str,
                       dated_bar, fill_net: float) -> dict:
    """Return a complete executable bound or a stable refusal code; never mutate."""
    budget = pending.get("entry_budget")
    refused = lambda code: {"shares": 0, "reason": code}
    if (not isinstance(budget, dict) or budget.get("schema") not in (
            "tiger.pending-budget.v1", "tiger.pending-budget.v2")
            or budget.get("known_at") != pending.get("signal_date")):
        return refused("signal_budget_missing")
    if frozen_entry_friction(pending) is None:
        return refused("signal_budget_invalid")
    swing = budget["schema"] == "tiger.pending-budget.v2"
    if not swing and "entry_setup" in budget:
        return refused("signal_budget_invalid")
    if budget.get("entry_template") not in {"A", "B", "C"}:
        return refused("entry_template_missing")
    if (type(budget.get("no_chase")) is not bool
            or (budget["no_chase"] and not _positive(budget.get("entry_ceiling")))):
        return refused("signal_budget_invalid")
    if budget["no_chase"] and (bar is None or not _positive(bar.open) or bar.open > budget["entry_ceiling"]):
        return refused("above_entry_ceiling" if swing else "sector_breadth_no_chase")
    if type(pending.get("shares")) is not int or pending["shares"] <= 0:
        return refused("signal_quantity_invalid")
    try:
        signal_date = date.fromisoformat(pending["signal_date"])
        if pending.get("signal_id") or swing:
            expected = next_scheduled_close(signal_date).date().isoformat()
        else:
            expected = next_trading_day(signal_date).isoformat()
    except (KeyError, TypeError, ValueError):
        return refused("signal_date_invalid")
    if budget.get("execution_date") != expected:
        return refused("signal_budget_date_invalid")
    if bar_date != expected:
        return refused("execution_window_missed" if bar_date > expected else "execution_not_due")
    for name, maximum in (("single_cap", config.MAX_SINGLE_POSITION_PCT),
                          ("risk_pct", config.RISK_R_PCT),
                          ("group_risk_pct", config.MAX_CHAIN_RISK_PCT),
                          ("gross_cap", max(row[3] for row in config.MRS_POSITION_CAP))):
        if not _positive(budget.get(name)) or budget[name] > maximum + 1e-12:
            return refused("signal_budget_invalid")
    if (type(budget.get("max_positions")) is not int
            or not 1 <= budget["max_positions"] <= config.MAX_PICKS_DEFAULT
            or not isinstance(budget.get("risk_group"), str) or not budget["risk_group"]):
        return refused("signal_budget_invalid")
    if any(position["ticker"] == pending["ticker"] for position in state["positions"]):
        return refused("already_held")
    if len(state["positions"]) >= budget["max_positions"]:
        return refused("position_slots_exhausted")
    if not _positive(fill_net) or not _positive(pending.get("stop_price")) or fill_net <= pending["stop_price"]:
        return refused("invalid_entry_or_stop")
    group = budget["risk_group"]
    keys = [group]
    risk_per_share = fill_net - pending["stop_price"]
    if swing:
        setup = budget.get("entry_setup")
        if (not _checked_setup(setup, budget, pending["ticker"], pending.get("chain", ""),
                              pending.get("sector", ""), pending["stop_price"], pending.get("entry_ref"))
                or not _positive(pending.get("risk_usd"))
                or pending["risk_usd"] != budget.get("approved_risk_usd")
                or pending["shares"] != budget.get("approved_shares")
                or bar.date != bar_date or fill_net != cost_adj_buy(bar.open, setup["fee_bps"])):
            return refused("signal_budget_invalid")
        if bar.open <= setup["key_level"]:
            return refused("opening_below_confirmation")
        keys = setup["risk_groups"]
        risk_per_share = fill_net - cost_adj_sell(pending["stop_price"], setup["fee_bps"])
        if cost_adj_sell(setup["resistance"], setup["fee_bps"]) - fill_net + 1e-12 < MIN_ROOM_R * risk_per_share:
            return refused("insufficient_net_room")
        if state.get("valuation_incomplete"):
            return refused("opening_holdings_valuation_unavailable")
    gross, groups = 0.0, {}
    for position in state["positions"]:
        observed = dated_bar(position["ticker"])
        if observed is None or observed[1] != bar_date or not _positive(observed[0].open):
            return refused("opening_holdings_valuation_unavailable")
        gross += position["shares"] * observed[0].open
        held_keys, reserved = reserved_risk(position, pending=False, swing=swing)
        for held_key in held_keys:
            groups[held_key] = groups.get(held_key, 0.0) + reserved
    equity = state["cash"] + gross
    if not _positive(equity):
        return refused("opening_equity_invalid")
    available_gross = max(0.0, equity * budget["gross_cap"] - gross)
    largest_group = max(groups.get(key, 0.0) for key in keys)
    available_group_risk = max(0.0, equity * budget["group_risk_pct"] - largest_group)
    quantities = {
        "signal_quantity": pending["shares"],
        "cash": int(max(0.0, state["cash"]) / fill_net),
        "single_position": int(equity * budget["single_cap"] / fill_net),
        "single_risk": int(equity * budget["risk_pct"] / risk_per_share),
        "gross": int(available_gross / fill_net),
        "group_risk": int(available_group_risk / risk_per_share),
    }
    if swing:
        quantities["approved_risk"] = int(pending["risk_usd"] / risk_per_share + 1e-12)
    shares = min(quantities.values())
    if shares <= 0:
        return refused("opening_" + min(quantities, key=quantities.get) + "_budget_exhausted")
    cost = shares * fill_net
    risk = shares * risk_per_share
    gross_after = (gross + cost) / equity
    single_after = cost / equity
    group_after = (largest_group + risk) / equity
    if (cost > state["cash"] + 1e-7 or gross_after > budget["gross_cap"] + 1e-10
            or single_after > budget["single_cap"] + 1e-10
            or risk / equity > budget["risk_pct"] + 1e-10
            or group_after > budget["group_risk_pct"] + 1e-10):
        raise AssertionError("Activity opening allocation violated an admitted budget")
    return {"shares": shares, "reason": "accepted", "opening_equity": equity,
            "positions_after": len(state["positions"]) + 1, "duplicate": False,
            "entry_price": fill_net,
            "entry_friction_cost": shares * (fill_net - (bar.open if swing else round(bar.open, 2)))
            if bar is not None else None,
            "gross_after": gross_after, "single_after": single_after,
            "group_risk_after": group_after, "risk_after": risk / equity,
            "risk_usd": risk, "risk_group": group, "budget": budget,
            **({"group_risks_after": {key: (groups.get(key, 0.0) + risk) / equity for key in keys},
                "room_r": (cost_adj_sell(setup["resistance"], setup["fee_bps"]) - fill_net) /
                          risk_per_share} if swing else {})}
