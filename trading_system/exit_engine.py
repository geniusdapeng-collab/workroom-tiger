"""纸面退出。新版短线统一用 swing_day，旧账保留原有版本的判定。

背景（架构债）：同一条出场纪律——次日开盘入场 / 止损优先（跳空按开盘价）/
浮盈≥2R 止损上移 +0.5R / 时间止损收盘离场——曾在 journal.py、simulator.py、
backtest.py 各写了一遍，且已经发生漂移（journal 曾把"开盘破止损的作废信号"
计入胜率，模拟盘却跳过）。本模块是唯一实现：

  simulate_trade()   批量仿真（journal 结算 / 回测共用）：给 OHLC 数组与
                     入场索引，返回 (出场索引, 出场价, R, 原因, 浮动状态)
  evaluate_day()     逐日判定（小G模拟盘共用）：给今日 Bar 与持仓状态，
                     返回当日动作（None=持有 / 止损 / 时间止损 / 保护触发）

约定（与白皮书§10/§14.1/§15 一致）：
  - 开盘价 ≤ 止损 → 信号作废（void），不是亏损交易；
  - 止损优先的保守假设：同日先判止损再判保护；
  - 跳空低开穿越止损按开盘价成交；
  - 时间止损：第 time_stop 个交易日收盘平仓；
  - 交易成本：COST_BPS 单边，买入价×(1+bps)、卖出价×(1-bps)（净口径）。
"""

from __future__ import annotations

import math
from dataclasses import dataclass

from . import config


@dataclass
class ExitResult:
    exit_i: int                 # 出场 bar 索引（-1 = 数据内未出场）
    exit_price: float
    r: float                    # 以 1R = 入场价-初始止损 计
    reason: str                 # 止损离场 / 保护性止盈 / 时间止损到期平仓 / ""
    protected: bool             # 是否触发过 2R 保护
    void: bool = False          # 开盘即破止损 → 信号作废


def cost_adj_buy(price: float, cost_bps: float | None = None) -> float:
    """买入净价（含单边成本）。cost_bps=None 用全局默认。"""
    bps = config.COST_BPS if cost_bps is None else cost_bps
    return price * (1 + bps / 10_000)


def cost_adj_sell(price: float, cost_bps: float | None = None) -> float:
    """卖出净价（含单边成本）。"""
    bps = config.COST_BPS if cost_bps is None else cost_bps
    return price * (1 - bps / 10_000)


def simulate_trade(o, h, l, c, entry_i: int, stop0: float,
                   time_stop: int | None = None,
                   protect_r: float | None = None,
                   cost_bps: float | None = None, *,
                   swing: bool = False, extension_d4: bool = False,
                   risk_exit_i: int | None = None) -> ExitResult | None:
    """从 entry_i（开盘入场 bar）仿真到止损/保护/时间止损。

    o/h/l/c：等长数值序列（numpy 或 list），entry_i 起为持仓期。
    返回 ExitResult；开盘即破止损返回 void=True 的结果；无法入场返回 None。
    R 与价格均为【含交易成本净口径】（v6.0）。
    """
    if swing:
        return _swing_trade(o, h, l, c, entry_i, stop0, cost_bps, extension_d4, risk_exit_i)
    time_stop = time_stop or config.TIME_STOP_DAYS[1]
    protect_r = protect_r if protect_r is not None else config.PROFIT_PROTECT_R
    n = len(c)
    if entry_i >= n:
        return None
    entry_raw = float(o[entry_i])
    if not (entry_raw > 0) or math.isnan(entry_raw):
        return None
    entry = cost_adj_buy(entry_raw, cost_bps)
    if entry_raw <= stop0:
        return ExitResult(exit_i=entry_i, exit_price=entry_raw, r=0.0,
                          reason="开盘即破止损位，信号作废", protected=False, void=True)

    r0 = entry - stop0
    stop, protected = stop0, False
    protect_level = entry + protect_r * r0
    last_i = min(entry_i + time_stop - 1, n - 1)

    for j in range(entry_i, last_i + 1):
        cj = c[j]
        if math.isnan(float(cj)):
            continue                                   # 停牌日：持仓不动
        lj, hj, oj = float(l[j]), float(h[j]), float(o[j])
        # 止损优先（保守假设）
        if not math.isnan(lj) and lj <= stop:
            gap = not math.isnan(oj) and oj < stop
            raw_exit = oj if gap else stop
            exit_p = cost_adj_sell(raw_exit, cost_bps)
            r = (exit_p - entry) / r0
            reason = "保护性止盈" if (protected and exit_p >= entry) else "止损离场"
            return ExitResult(j, exit_p, r, reason, protected)
        # 浮盈 ≥2R → 止损上移至 +0.5R
        if not protected and not math.isnan(hj) and hj >= protect_level:
            stop = max(stop, entry + 0.5 * r0)
            protected = True
        # 时间止损：第 time_stop 个交易日收盘离场
        if j - entry_i + 1 >= time_stop:
            exit_p = cost_adj_sell(float(cj), cost_bps)
            return ExitResult(j, exit_p, (exit_p - entry) / r0,
                              "时间止损到期平仓", protected)

    # 数据内未出场：返回浮动状态（exit_i=-1，r 为浮动 R）
    last_close = float(c[last_i])
    r_live = (cost_adj_sell(last_close, cost_bps) - entry) / r0
    return ExitResult(-1, last_close, r_live, "", protected)


@dataclass
class DayAction:
    """逐日判定结果（小G模拟盘用）。"""
    action: str                 # "hold" / "exit" / "protect"
    exit_price: float = 0.0
    reason: str = ""
    next_stop: float | None = None
    deadline: int | None = None


def swing_day(opening: float, high: float, low: float, close: float, *,
              entry: float, stop: float, risk: float, bps: float, day: int,
              deadline: int = 5, extension_d4: bool = False,
              risk_exit: bool = False) -> DayAction:
    """One completed long-only session. Entry and risk are frozen NET amounts.

    Only the previously active stop can be filled. A D4 extension is solely
    for a separate comparison with contemporaneous sector, event and risk
    approval. Daily production positions always use the five-session policy.
    """
    if (type(day) is not int or day < 1 or deadline not in (5, 15)
            or not all(math.isfinite(x) and x > 0 for x in
                       (entry, stop, risk, opening, high, low, close))
            or not 0 <= bps < 10_000
            or not low <= min(opening, close) <= max(opening, close) <= high):
        raise ValueError("Invalid short swing session or position")
    if opening <= stop:
        return DayAction("exit", opening, "跳空低开触发止损" if opening < stop else "触及止损离场")
    if risk_exit:
        return DayAction("exit", opening, "风险事件退出")
    if day > deadline:
        return DayAction("exit", opening, "到期缺行情后首次可成交开盘退出")
    if low <= stop:
        reason = "保护性止盈" if cost_adj_sell(stop, bps) > entry else "触及止损离场"
        return DayAction("exit", stop, reason)
    if day == deadline:
        return DayAction("exit", close, f"D{deadline} 预定收盘退出")
    next_stop = stop
    if day == 4 and extension_d4 and cost_adj_sell(close, bps) >= entry + risk:
        deadline = 15
        next_stop = max(stop, entry / (1 - bps / 10_000))
    if cost_adj_sell(high, bps) >= entry + config.PROFIT_PROTECT_R * risk:
        next_stop = max(next_stop, (entry + 0.5 * risk) / (1 - bps / 10_000))
    return DayAction("protect" if next_stop > stop else "hold",
                     next_stop=next_stop, deadline=deadline)


def _swing_trade(o, h, l, c, entry_i, stop, bps, extension_d4, risk_exit_i):
    """Run the same transition on pre-aligned cash-session arrays."""
    if not (len(o) == len(h) == len(l) == len(c)) or entry_i < 0:
        raise ValueError("Unaligned short swing session series")
    if entry_i >= len(c) or not math.isfinite(o[entry_i]) or o[entry_i] <= 0:
        return None
    if o[entry_i] <= stop:
        return ExitResult(entry_i, float(o[entry_i]), 0, "开盘即破止损位，信号作废", False, True)
    if bps is None:
        raise ValueError("Short swing simulation requires signal-time costs")
    entry = cost_adj_buy(float(o[entry_i]), bps)
    risk = entry - cost_adj_sell(stop, bps)
    protected, deadline, mark = False, 5, entry
    for j in range(entry_i, len(c)):
        bar = [float(values[j]) for values in (o, h, l, c)]
        if not all(math.isfinite(value) and value > 0 for value in bar):
            continue  # No fictitious fill. Exit on resumption if past the deadline.
        action = swing_day(*bar, entry=entry, stop=stop, risk=risk, bps=bps,
                           day=j - entry_i + 1, deadline=deadline,
                           extension_d4=extension_d4,
                           risk_exit=risk_exit_i is not None and j >= risk_exit_i)
        if action.action == "exit":
            net = cost_adj_sell(action.exit_price, bps)
            return ExitResult(j, net, (net - entry) / risk, action.reason, protected)
        protected |= action.action == "protect"
        stop, deadline = action.next_stop, action.deadline
        mark = cost_adj_sell(bar[3], bps)
    return ExitResult(-1, mark, (mark - entry) / risk, "待结算", protected)


def evaluate_day(bar_open: float, bar_high: float, bar_low: float, bar_close: float,
                 entry_price: float, stop: float, days_held: int,
                 time_stop: int | None = None,
                 protect_r: float | None = None) -> DayAction:
    """单根日 K 的出场纪律判定（与 simulate_trade 同一套规则语义）：

    1. 盘中触及止损（low ≤ stop）→ 跳空按开盘价，否则按止损价；
    2. 持仓满 time_stop 且未推进（收盘 < 成本×1.01）→ 收盘时间止损；
    3. 浮盈 ≥ protect_r × R → 返回 protect（调用方上移止损至成本线）。
    """
    time_stop = time_stop or config.TIME_STOP_DAYS[1]
    protect_r = protect_r if protect_r is not None else config.PROFIT_PROTECT_R
    if bar_low <= stop:
        exit_p = round(min(stop, bar_open), 2)
        reason = "跳空低开触发止损" if bar_open < stop else "触及止损离场"
        return DayAction("exit", exit_p, reason)
    if days_held >= time_stop and bar_close < entry_price * 1.01:
        return DayAction("exit", round(bar_close, 2),
                         f"时间止损（{time_stop} 日未推进）")
    if bar_close >= entry_price + protect_r * abs(entry_price - stop) \
            and stop < entry_price:
        return DayAction("protect")
    return DayAction("hold")
