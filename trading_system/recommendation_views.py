"""Human-readable price paths from the frozen daily recommendation record."""
from html import escape
from math import isfinite

from .stock_labels import stock_label


def price_chart(dates, closes, marks=()):
    values = [closes.get(d) for d in dates]
    observed = [v for v in values if isinstance(v, (int, float)) and isfinite(v) and v > 0]
    if not observed:
        return "<p class='sub'>尚无可核验的收盘行情。</p>"
    low, high = min(observed), max(observed)
    svg = ["<svg viewBox='0 0 440 130' width='100%' role='img' aria-label='逐交易日收盘走势'>"]
    dates_text = []
    prev = None
    for index, (day, value) in enumerate(zip(dates, values)):
        x = 32 + index * 75
        svg.append(f"<text x='{x}' y='123' text-anchor='middle' fill='currentColor' font-size='12'>{escape(day[5:])}</text>")
        if value is None:
            prev = None
            dates_text.append(f"{day} 缺行情")
            continue
        y = 56 if high == low else 85 - (value - low) / (high - low) * 50
        if prev:
            svg.append(f"<line x1='{prev[0]}' y1='{prev[1]:.1f}' x2='{x}' y2='{y:.1f}' stroke='#4189b5' stroke-width='2.5'/>")
        marker = day in marks
        color = "#c37522" if marker else "#287e9e"
        svg.append(f"<circle cx='{x}' cy='{y:.1f}' r='{5 if marker else 3}' fill='{color}'/>"
                   f"<text x='{x}' y='{y-10:.1f}' text-anchor='middle' fill='currentColor' font-size='12'>{value:.2f}</text>")
        if marker:
            svg.append(f"<text x='{x}' y='106' text-anchor='middle' fill='currentColor' font-size='11'>曾入选</text>")
        dates_text.append(f"{day} {value:.2f}" + ("（入选）" if marker else ""))
        prev = (x, y)
    svg.extend(["</svg>", "<details><summary>查看逐日数据</summary><p>",
                escape(" ｜ ".join(dates_text)), "</p></details>"])
    return "".join(svg)


def change_summary(start, points):
    base = points.get(start)
    if not base:
        return "推荐日收盘价待补"
    last = max(points)
    if last == start:
        return "已记录推荐日收盘，等待下个交易日"
    return f"截至 {last}，较入选日 {(points[last] / base - 1) * 100:+.2f}%"


def history_section(tracking):
    cohorts = tracking.get("history", {})
    out = ["<section id='recommendation-history'><h2>历史推荐走势</h2>"]
    if not cohorts:
        out.append("<p>暂无可回看的早期推荐记录。</p>")
    for day, record in cohorts.items():
        out.append(f"<details class='card'><summary>{escape(day)} 入选 · {len(record['stocks'])} 只</summary>")
        for symbol, points in record["stocks"].items():
            out.append(f"<article><h3>{escape(stock_label(symbol))}</h3><p>{escape(change_summary(day, points))}</p>")
            out.append(price_chart(record["sessions"], points, [day]))
            out.append("</article>")
        out.append("</details>")
    return "".join(out) + "</section>"
