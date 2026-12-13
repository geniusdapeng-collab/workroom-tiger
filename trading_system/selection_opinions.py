"""Reader-facing selection reasons and opinions derived from one report's decisions."""
from __future__ import annotations

from .recommendation_scope import DAILY_RESEARCH_LIMIT

import math

from . import config
from .data_models import PipelineResult
from .short_swing import enabled as swing_enabled

SETUPS = {"A": "放量突破后回踩确认", "B": "波动收窄后放量启动", "C": "趋势回撤企稳"}
SWING_SETUPS = {
    "A": "放量突破后缩量回踩，再次走强",
    "B": "波动与成交量收缩后当日放量突破",
    "C": "上升趋势中回撤后收复均线与昨日高点",
}
METHOD = ("先按价格、成交额、历史行情和波动筛选，再比较相对强度、均线和价格形态。"
          "本栏每天最多列出十只股票。优先列出纸面计划和模型点名标的，余位先比较入场形态，再按综合分排序。"
          "买入意见另按本期风控、研究证据与最终计划判断。是否实际交易由你决定。")
REASONS = {
    "market_block": "市场风控暂停新开仓", "kill_switch": "市场冲击触发暂停开仓",
    "entry_template_missing": "尚未出现策略要求的入场形态",
    "sector_outside_standard_channel": "所在板块未达到标准开仓条件",
    "tss_below_standard": "个股综合分未达到标准开仓要求",
    "no_legal_probe_channel": "未满足轻仓条件", "tss_below_probe": "个股综合分未达到轻仓要求",
    "existing_or_pending_position": "已有持仓或待执行计划",
    "position_slots_exhausted": "组合仓位名额已满", "group_risk_budget_exhausted": "同组风险预算已用尽",
    "gross_budget_exhausted": "组合总预算已用尽", "sector_breadth_no_chase": "板块上涨面不足，禁止追价",
    "market_data_unknown": "必需市场数据或基准历史不足，等待核验",
    "market_watch_only": "风险分档只允许观察",
    "sector_evidence_missing": "缺少板块归属或有效主题成员证据",
    "sector_chase_evidence_missing": "缺少可核验的追价边界",
    "severe_chain_risk": "关联产业链存在严重风险",
    "chain_risk_unknown": "关联科技产业链的风险未核实",
    "dual_tss_below_threshold": "原始分与修正分未同时达到本档要求",
    "setup_mismatch": "形态、价格或止损与原始行情不一致",
    "setup_expired": "本次形态的首个开盘窗口已过",
    "resistance_unknown": "找不到已确认且未被收盘突破的上方阻力",
    "insufficient_net_room": "扣除双边成本后净空间不足 1R",
    "event_window_unknown": "无法核实覆盖至第 5 日退出的财报窗口",
    "earnings_in_window": "预计持有期内将经历财报",
    "cash_exhausted": "可用现金不足一股",
    "existing_budget_unverifiable": "持仓估值、待执行预留或现金无法核实",
    "risk_budget_below_one_share": "剩余风险额度不足一股",
    "position_budget_below_one_share": "剩余仓位额度不足一股",
    "invalid_entry_or_stop": "入场价或止损价无效",
    "invalid_stop_distance": "止损距离无效",
    "currency_blocked": "账户币种限制阻止入账",
    "compliance_rejected": "未通过交易规则校验",
}


def _score(candidate):
    value = candidate.tss_final if candidate else None
    return value if isinstance(value, (int, float)) and math.isfinite(value) else None


def selection_opinions(result: PipelineResult, status: dict | None, instructions: list | None):
    swing = swing_enabled(result.raw)
    setups = SWING_SETUPS if swing else SETUPS
    candidates = {item.ticker: item for item in result.watchlist}
    plans = {item.ticker: item for item in result.picks}
    decisions = {item["symbol"]: item for item in instructions or []}
    cards = {item["symbol"]: item for item in (status or {}).get("securities", [])}
    rejections = {item["ticker"]: item.get("reasons", []) for item in
                  (result.raw.get("rejections") or {}).get("candidates", [])}
    shaped = sorted((c for c in candidates.values() if c.entry_template in setups and _score(c) is not None),
                    key=lambda c: (-c.tss_final, c.ticker))
    ranked = sorted((c for c in candidates.values() if _score(c) is not None and _score(c) > 0),
                    key=lambda c: (-c.tss_final, c.ticker))
    symbols = list(dict.fromkeys([*plans, *decisions, *(c.ticker for c in shaped),
                                  *(c.ticker for c in ranked)]))[:DAILY_RESEARCH_LIMIT]
    blocked = any((result.raw.get(k) or {}).get("execution_blocked")
                  for k in ("accounting", "currency_policy"))
    market_closed = result.mrs is not None and not result.mrs.allow_new_positions
    model_required = (result.raw.get("model") or {}).get("required") is True
    market_score = (result.raw.get("swing_market") or {}).get("eligible_score")
    rows = []
    for symbol in symbols:
        candidate, plan = candidates.get(symbol), plans.get(symbol)
        decision, card = decisions.get(symbol, {}), cards.get(symbol, {})
        buy = (plan is not None and not blocked and not market_closed
               and result.action not in {"WAIT", "AVOID", "WAIT_EVIDENCE"}
               and (not swing or result.action == "BUY" and not rejections.get(symbol)
                    and isinstance(market_score, (float, int)) and math.isfinite(market_score)
                    and market_score >= config.LIGHT_PROBE["mrs_lo"])
               and (not model_required or decision.get("action") == "buy")
               and (status is None or (card.get("qualified") and card.get("state") == "BUY")))
        selection = []
        template = setups.get(candidate.entry_template) if candidate else None
        if template:
            selection.append(f"精评识别到「{template}」。")
        score = _score(candidate)
        if score is not None:
            selection.append(f"个股综合分 {score:g}/10。")
        if candidate:
            for label, value in (("价格结构", candidate.s_structure), ("动能", candidate.s_momentum),
                                 ("期权", candidate.s_options)):
                selection.append(f"{label} {value:g}/10。" if value is not None and math.isfinite(value)
                                 else f"{label}维度数据缺失。")
            if not template:
                selection.append("当前尚无确认的入场形态。")
        if decision.get("why_this"):
            selection.append(decision["why_this"])
        if not selection:
            selection.append("已进入本期计划复核名单。" if plan else "模型将其列入本期观察名单。")
        reasons = []
        if buy:
            reasons.append("已通过本期检查，系统已给出纸面买入计划。")
            if swing:
                reasons.append(f"入场参考 {plan.entry_price}，止损 {plan.stop_price}。只在下一交易日开盘复核。")
            else:
                reasons.append(f"计划入场价 {plan.entry_price:g}，止损价 {plan.stop_price:g}。")
        else:
            if swing and market_closed:
                reasons.append("本期市场风险限制暂停新开仓。")
            elif market_closed:
                reasons.append(f"市场分 {result.mrs.mrs_star:g}/10，本期风控暂停新开仓。")
            if blocked:
                reasons.append("本期账户执行受限。")
            if card.get("state") == "WAIT_EVIDENCE":
                reasons.append("必需研究证据仍有缺口。")
            for code in rejections.get(symbol, []):
                if market_closed and code in {"market_block", "kill_switch"}:
                    continue
                if code in REASONS or swing:
                    reasons.append(REASONS.get(code, f"本轮限制记录 {code}") + "。")
            if not reasons:
                reasons.append(decision.get("action_summary") if decision.get("action") == "watch"
                               and decision.get("action_summary") else "本期没有这只股票的最终买入许可。")
        rows.append({"symbol": symbol, "selection": " ".join(selection), "buy": bool(buy),
                     "reason": " ".join(reasons), "condition": decision.get("entry_condition") or ""})
    return rows
