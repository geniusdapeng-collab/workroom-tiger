"""Additional checks for fresh US cash-session paper plans, before model review."""
from __future__ import annotations

from dataclasses import asdict
from datetime import date

from . import config, short_swing
from .activity import risk_groups
from .exit_engine import cost_adj_buy, cost_adj_sell
from .market_close import next_scheduled_close
from .redline.execution import StrictObservationError
from .short_swing import HOLD_DAYS, MAX_ROOM_RANK, MIN_ROOM_R, SWING_POLICY, finite
from .simulator import friction_bps


def _day(value):
    try:
        parsed = date.fromisoformat(value)
    except (ValueError, TypeError):
        return None
    return parsed if parsed.isoformat() == value else None


def event_window(context, symbol, confirmation):
    """Require positive evidence of the next publication beyond the holding window."""
    calendar = context.get("event_calendar")
    admitted, signal = _day(context.get("trade_date")), _day(confirmation)
    if not calendar or not admitted or not signal or admitted < signal:
        return {}, "event_window_unknown"
    try:
        first = next_scheduled_close(signal).date()
        if first != next_scheduled_close(admitted).date():
            return {}, "setup_expired"
        last = first
        for _ in range(HOLD_DAYS - 1):
            last = next_scheduled_close(last).date()
    except StrictObservationError:
        return {}, "event_window_unknown"
    overlay = calendar.to_dict().get("earnings", {}).get(symbol)
    data = context.get("swing_earnings", {}).get(symbol)
    timing, source = "unknown", "reviewed_earnings_overlay"
    ed = _day(overlay)
    if data is not None:
        if not isinstance(data, dict):
            return {}, "event_window_unknown"
        source = data.get("source_id")
        timing = data.get("timing", "unknown")
        observed = _day(data.get("date"))
        if (not isinstance(source, str) or not source.strip() or observed is None
                or timing not in ("before_open", "after_close", "unknown")
                or overlay is not None and ed != observed):
            return {}, "event_window_unknown"
        ed = observed
    if ed is None or ed < first:
        return {}, "event_window_unknown"
    if ed < last or (ed == last and timing != "after_close"):
        return {}, "earnings_in_window" if timing != "unknown" else "event_window_unknown"
    return {"execution_date": first.isoformat(), "event_clear_to": last.isoformat(),
            "earnings_date": ed.isoformat(), "earnings_timing": timing,
            "earnings_source_id": source}, None


def permit(context, candidate, sector, light):
    """Rebind a template to its exact OHLCV before computing an executable range."""
    mrs = context["mrs"]
    score = context.get("swing_market", {}).get("eligible_score")
    if not finite(score) or not finite(mrs.mrs_star):
        return {}, "market_data_unknown"
    if min(mrs.mrs_star, score) < config.LIGHT_PROBE["mrs_lo"]:
        return {}, "market_watch_only"
    if not sector or not sector.in_main_pool or not finite(sector.shs) or sector.shs < short_swing.MAIN_SHS:
        return {}, "sector_outside_standard_channel"
    coverage = context.get("swing_breadth", {}).get(sector.etf, {})
    if (not coverage.get("reliable") or not finite(sector.breadth)
            or coverage.get("breadth") != sector.breadth or not config.BREADTH_HEALTHY <= sector.breadth <= 100
            or candidate.ticker not in coverage["member_above"]):
        return {}, "sector_evidence_missing"
    groups = risk_groups(candidate.ticker, candidate.chain_id, sector.etf)
    risk = short_swing.chain_risk(groups, context.get("tech_signals", []))
    if risk:
        return {}, risk
    threshold = config.LIGHT_PROBE["tss"] if light else short_swing.STANDARD_TSS
    if not all(finite(v) and threshold <= v <= 10 for v in (candidate.tss, candidate.tss_final)):
        return {}, "dual_tss_below_threshold"
    frame = context["market_data"]["stock_ohlcv"].get(candidate.ticker)
    setup = short_swing.detect_setup(frame)
    if (not setup or setup.template != candidate.entry_template or candidate.key_level != setup.key_level
            or candidate.stop_price != setup.stop_price or candidate.price != setup.facts["close"]
            or not finite(candidate.adv_usd) or candidate.adv_usd < config.SCAN_MIN_ADV_USD):
        return {}, "setup_mismatch"
    target = short_swing.resistance(frame)
    if not target:
        return {}, "resistance_unknown"
    fee = friction_bps(candidate.adv_usd)
    entry = cost_adj_buy(candidate.price, fee)
    stop = cost_adj_sell(setup.stop_price, fee)
    risk_unit = entry - stop
    room = (cost_adj_sell(target["resistance"], fee) - entry) / risk_unit
    ceiling = ((target["resistance"] + MIN_ROOM_R * setup.stop_price) * (1 - fee / 10000)
               / ((1 + MIN_ROOM_R) * (1 + fee / 10000)))
    if room + 1e-12 < MIN_ROOM_R or candidate.price > ceiling:
        return {}, "insufficient_net_room"
    events, reason = event_window(context, candidate.ticker, setup.confirmation_date)
    if reason:
        return {}, reason
    breadth = {k: v for k, v in coverage.items() if k != "member_above"}
    breadth["without_candidate"] = (100 * (coverage["above"] - coverage["member_above"][candidate.ticker])
                                    / (coverage["available"] - 1))
    return {**asdict(setup), **events, **target, "policy": SWING_POLICY,
            "sector_breadth": sector.breadth, "breadth_evidence": breadth,
            "no_chase": True, "entry_ceiling": ceiling, "entry_net": entry, "fee_bps": fee,
            "risk_per_share": risk_unit, "room_r": room, "risk_groups": groups}, None


def available_cash(state):
    """Pending entries reserve estimated principal including entry cost."""
    if not isinstance(state, dict) or not finite(state.get("cash")) or state["cash"] < 0:
        return None
    cash = state["cash"]
    for pending in state.get("pending", []):
        fee = pending.get("entry_budget", {}).get("entry_friction_bps", config.COST_BPS)
        if (not finite(fee) or not 0 < fee < 10000 or not finite(pending.get("entry_ref"))
                or pending["entry_ref"] <= 0 or type(pending.get("shares")) is not int or pending["shares"] <= 0):
            return None
        cash -= pending["shares"] * cost_adj_buy(pending["entry_ref"], fee)
    return max(cash, 0.0)


def priority(pick, details):
    detail = details[pick.ticker]
    setup = detail["entry_setup"]
    return (not detail["standard"], -min(detail["tss_raw"], pick.tss_final),
            -min(MAX_ROOM_RANK, setup["room_r"]), setup["fee_bps"], pick.ticker)


def card(pick, detail):
    setup = detail["entry_setup"]
    return (
        f"【短线纸面计划】{pick.ticker} · {detail['mode']} · {pick.entry_template} 形态\n"
        f"锚点 {setup['anchor_date']}，确认 {setup['confirmation_date']}，"
        f"仅 {setup['execution_date']} 首次开盘有效，不分批加仓。\n"
        f"开盘原价须高于 {setup['key_level']} 且不超过 {setup['entry_ceiling']}，"
        f"参考 {pick.entry_price:.4f}，初始止损 {pick.stop_price:.4f}，最多 {pick.shares} 股。\n"
        f"已确认阻力 {setup['resistance']:.4f}（{setup['resistance_confirmed']}），"
        f"单边成本 {setup['fee_bps']:g} 基点，净空间 {setup['room_r']:.2f}R，"
        f"预计风险 {pick.risk_usd:.2f} 美元，跳空损失可能更高。\n"
        f"第 3 日复查，第 5 日 {setup['event_clear_to']} 预定收盘退出，"
        "净浮盈触及 2R 后下一交易日保护至净 0.5R。"
    )
