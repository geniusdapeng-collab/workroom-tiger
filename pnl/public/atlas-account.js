"use strict";

(() => {
  const views = new WeakMap();
  const cash = "现金";
  const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
  const price = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 6 });
  const amount = new Intl.NumberFormat("en-US", { maximumFractionDigits: 8 });
  const time = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  });
  const stamp = value => time.format(typeof value === "number" ? value : Date.parse(value));
  const positive = n => Number.isFinite(n) && n > 0;
  const ticker = s => typeof s === "string" && /^[A-Z0-9][A-Z0-9.^=-]{0,19}$/.test(s);
  const sign = n => n > 0 ? "+" : "";
  const weight = value => (value * 100).toFixed(2) + "%";
  const points = n => sign(n) + amount.format(+n.toFixed(4)) + " 个百分点";
  const tone = n => n > 0 ? "aa-gain" : n < 0 ? "aa-loss" : "aa-flat";

  function el(tag, css, text) {
    const result = document.createElement(tag);
    if (css) result.className = css;
    if (text !== undefined) result.textContent = text;
    return result;
  }

  function svg(tag, attributes, label) {
    const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
    if (label !== undefined) node.textContent = label;
    return node;
  }

  function fact(label, value, css) {
    const row = el("div", "aa-fact");
    row.append(el("span", "", label), el("strong", css, value));
    return row;
  }

  function button(text, action) {
    const item = el("button", "", text);
    item.type = "button";
    item.addEventListener("click", action);
    return item;
  }

  // The summary is chronological. Public record pages arrive newest first
  // and may shift by one or more entries while the page is being read.
  function verifiedPage(records, history, offset, existingIds) {
    if (!Array.isArray(records) || !records.length || offset + records.length > history.length) return null;
    const ids = new Set();
    for (const [i, row] of records.entries()) {
      const sequence = history.length - offset - i;
      const summary = history[sequence - 1];
      const start = sequence === 1 ? -Infinity : Date.parse(history[sequence - 2]?.asOf);
      const end = Date.parse(summary?.asOf);
      if (!row || !Number.isFinite(end) || !(end > start) || sequence !== row.sequence
        || summary.asOf !== row.asOf || row.account?.currency !== "USD"
        || !positive(row.account.nav) || row.account.nav !== summary.nav
        || !Number.isFinite(row.account.cash) || row.account.cash < 0
        || !Array.isArray(row.positions) || row.positions.length > 500
        || !Array.isArray(row.trades) || row.trades.length > 2000) return null;
      const symbols = new Set();
      let total = row.account.cash;
      for (const p of row.positions) {
        if (!ticker(p?.symbol) || symbols.has(p.symbol) || !positive(p.quantity)
          || !positive(p.marketValue) || !positive(p.price) || !Number.isFinite(p.avgCost) || p.avgCost < 0
          || !Number.isFinite(p.unrealizedPnl)
          || Math.abs(p.unrealizedPnl - (p.marketValue - p.quantity * p.avgCost)) > Math.max(1e-7, Math.abs(p.unrealizedPnl) * 1e-8)
          || Math.abs(p.price * p.quantity - p.marketValue) > Math.max(.02, p.marketValue * 1e-8)) return null;
        symbols.add(p.symbol);
        total += p.marketValue;
      }
      if (!positive(total) || Math.abs(total - row.account.nav) > Math.max(.02, total * 1e-8)) return null;
      for (const t of row.trades) {
        if (!ticker(t?.symbol) || !["buy", "sell"].includes(t.side)
          || typeof t.id !== "string" || !t.id || existingIds.has(t.id) || ids.has(t.id)
          || !(Date.parse(t.executedAt) > start && Date.parse(t.executedAt) <= end)
          || !positive(t.quantity) || !positive(t.price) || !Number.isFinite(t.fees) || t.fees < 0) return null;
        ids.add(t.id);
      }
    }
    return ids;
  }

  // A full sale still contributes, even if the ticker has left the portfolio.
  // Unexplained changes in share count (e.g. corporate actions) stay unpriced.
  function contributions(before, after) {
    const rows = new Map();
    function row(symbol) {
      if (!rows.has(symbol)) rows.set(symbol, { symbol, change: 0, shares: 0, turnover: 0 });
      return rows.get(symbol);
    }
    for (const [book, direction] of [[before, -1], [after, 1]]) {
      for (const p of book.positions) {
        const item = row(p.symbol);
        item.change += direction * p.marketValue;
        item.shares += direction * p.quantity;
        item.turnover += p.quantity;
      }
    }
    for (const trade of after.trades) {
      const item = row(trade.symbol);
      const direction = trade.side === "sell" ? 1 : -1;
      item.change += direction * trade.quantity * trade.price - trade.fees;
      item.shares += direction * trade.quantity;
      item.turnover += trade.quantity;
    }
    return [...rows.values()].map(item => {
      const delta = 100 * item.change / before.account.nav;
      const reconciled = Math.abs(item.shares) <= item.turnover * Number.EPSILON * 32 && Number.isFinite(delta);
      return { symbol: item.symbol, change: reconciled ? item.change : null, delta: reconciled ? delta : null };
    }).sort((a, b) => (b.delta ?? -Infinity) - (a.delta ?? -Infinity));
  }

  // There is no run ID on an execution. Compare the two observed streams
  // within a closed, non-overlapping interval, never infer a fill or causality.
  function comparison(records, research, appearances, qualifies) {
    const from = Date.parse(records[0].asOf);
    const until = Date.parse(records.at(-1).asOf);
    const rows = [];
    const bySymbol = new Map();
    const buys = new Map();
    for (const record of records) {
      for (const t of record.trades) {
        if (t.side !== "buy") continue;
        if (!buys.has(t.symbol)) buys.set(t.symbol, []);
        buys.get(t.symbol).push(t);
      }
    }
    for (const run of research) {
      if (run?.executionMode !== "paper" || run.status !== "completed" || !Array.isArray(run.executionDecisions) || !qualifies(run)) continue;
      for (const plan of run.executionDecisions) {
        if (plan?.action !== "buy" || !ticker(plan.symbol) || !positive(plan.entry_price)
          || !Number.isSafeInteger(plan.shares) || plan.shares < 1) continue;
        const events = appearances?.[plan.symbol];
        const references = Array.isArray(events) ? events.filter(item => item?.runId === run.runId
          && item.sequence === run.sequence && item.action === plan.action && item.asOf === run.asOf) : [];
        const start = references.length === 1 ? Date.parse(references[0].publishedAt) : NaN;
        const end = Date.parse(plan.valid_for);
        const row = { plan, sequence: run.sequence, start, end };
        if (!(start >= Date.parse(run.asOf) && end > start)) row.reason = "发布时间或有效期无法核对";
        else {
          if (!bySymbol.has(plan.symbol)) bySymbol.set(plan.symbol, []);
          bySymbol.get(plan.symbol).push(row);
        }
        rows.push(row);
      }
    }
    for (const [symbol, windows] of bySymbol) {
      let latestEnd;
      for (const row of windows.sort((a, b) => a.start - b.start)) {
        if (latestEnd && row.start <= latestEnd.end) {
          row.reason = latestEnd.reason = "同股计划时段重叠，无法拆分";
        }
        if (!latestEnd || latestEnd.end < row.end) latestEnd = row;
      }
      for (const row of windows) {
        if (row.reason) continue;
        if (row.start < from || row.end > until) {
          row.reason = "已加载账页未覆盖完整时段";
          continue;
        }
        const matching = (buys.get(symbol) || []).filter(t => {
          const date = Date.parse(t.executedAt);
          return date > row.start && date <= row.end;
        });
        if (!matching.length) {
          row.reason = "同期未见该股买入回报";
          continue;
        }
        row.shares = matching.reduce((sum, t) => sum + t.quantity, 0);
        row.mean = matching.reduce((sum, t) => sum + t.price * t.quantity, 0) / row.shares;
        row.premium = 100 * (row.mean / row.plan.entry_price - 1);
        if (!Number.isFinite(row.premium)) row.reason = "价差无法核算";
      }
    }
    return rows;
  }

  // Circle areas share one scale. Each new bubble touches a neighbour,
  // choosing the free position that keeps the cloud compact.
  function layout(assets) {
    const circles = [];
    for (const asset of assets) {
      const r = 100 * Math.sqrt(asset.marketValue / assets[0].marketValue);
      let best = null;
      for (const anchor of circles) {
        for (let k = 0; k < 72; k++) {
          const angle = k * Math.PI / 36;
          const x = anchor.x + (r + anchor.r + 10) * Math.cos(angle);
          const y = anchor.y + (r + anchor.r + 10) * Math.sin(angle);
          const score = Math.hypot(x, 1.35 * y);
          if (best && score >= best.score) continue;
          if (circles.every(item => Math.hypot(x - item.x, y - item.y) >= r + item.r + 9.99)) best = { x, y, score };
        }
      }
      circles.push({ asset, r, x: best?.x ?? 0, y: best?.y ?? 0 });
    }
    const left = Math.min(...circles.map(c => c.x - c.r));
    const top = Math.min(...circles.map(c => c.y - c.r));
    const width = Math.max(...circles.map(c => c.x + c.r)) - left;
    const height = Math.max(...circles.map(c => c.y + c.r)) - top;
    const scale = Math.min(444 / width, 242 / height);
    return circles.map(c => ({
      asset: c.asset, r: scale * c.r,
      x: 240 + (c.x - left - width / 2) * scale,
      y: 140 + (c.y - top - height / 2) * scale,
    }));
  }

  function bubbleChart(assets, selected, choose) {
    const chart = svg("svg", { viewBox: "0 0 480 280", class: "aa-map", "aria-hidden": "true" });
    const defs = svg("defs", {});
    const light = svg("radialGradient", { id: "aa-light", cx: "35%", cy: "22%", r: "78%" });
    light.append(svg("stop", { offset: 0, "stop-color": "white", "stop-opacity": .21 }),
      svg("stop", { offset: .68, "stop-color": "white", "stop-opacity": 0 }),
      svg("stop", { offset: 1, "stop-color": "black", "stop-opacity": .22 }));
    defs.append(light);
    chart.append(defs);
    const visible = assets.slice(0, 12);
    if (!visible.includes(selected)) visible[11] = selected;
    for (const { asset, x, y, r } of layout(visible)) {
      const group = svg("g", { class: "aa-orb " + tone(asset.unrealizedPnl), transform: "translate(" + x + " " + y + ")" });
      const label = weight(asset.weight);
      group.append(svg("title", {}, asset.symbol + " · " + usd.format(asset.marketValue) + " · " + label),
        svg("circle", { r, fill: "currentColor" }), svg("circle", { r, fill: "url(#aa-light)" }));
      if (asset === selected) group.append(svg("circle", { r: r + 4, class: "aa-ring", fill: "none" }));
      const symbol = asset.symbol.length * .7 + 1;
      const font = Math.min(34, r * .68, r * 1.78 / symbol);
      if (font >= 12) {
        group.append(svg("text", { y: r >= 49 ? -4 : font * .35, "font-size": font }, asset.symbol));
        if (r >= 49) group.append(svg("text", { y: r * .38, "font-size": Math.min(26, r * .34) }, label));
      }
      if (assets.length > 1) group.addEventListener("click", () => choose(asset.symbol));
      chart.append(group);
    }
    return chart;
  }

  function assetView(container, record, previous, selected) {
    const assets = [...record.positions, { symbol: cash, marketValue: record.account.cash }]
      .filter(item => item.marketValue > 0)
      .sort((a, b) => b.marketValue - a.marketValue)
      .map(item => ({ ...item, weight: item.marketValue / record.account.nav }));
    const left = el("div", "aa-field");
    const right = el("div", "aa-book");
    const picker = el("select", "aa-picker");
    picker.setAttribute("aria-label", "选择资产查看明细");
    for (const item of assets) {
      const option = el("option", "", item.symbol + " · " + weight(item.weight));
      option.value = item.symbol;
      picker.append(option);
    }
    const info = el("div", "aa-info");
    info.setAttribute("aria-live", "polite");
    const summary = el("div", "aa-summary");
    summary.append(el("span", "", "净资产 · USD"), el("strong", "", usd.format(record.account.nav)),
      el("p", "", record.positions.length + " 只股票　/　本笔回报 " + record.trades.length + " 笔成交"));
    right.append(summary);
    if (assets.length > 1) right.append(picker);
    right.append(info);
    container.replaceChildren(left, right);
    function choose(symbol) {
      const asset = assets.find(item => item.symbol === symbol) || assets[0];
      selected.symbol = picker.value = asset.symbol;
      const legend = record.positions.length
        ? "面积按市值绘制 · 青绿为浮盈，珊瑚红为浮亏"
        : "本笔快照仅有现金";
      left.replaceChildren(bubbleChart(assets, asset, choose), el("p", "", legend));
      if (assets.length > 12) left.append(el("p", "", "显示市值前 12 项，选中其他资产时替换末项。"));
      info.replaceChildren(fact(asset.symbol, usd.format(asset.marketValue)));
      if (asset.symbol !== cash) {
        info.append(fact("数量", amount.format(asset.quantity) + " 股"),
          fact("成本均价 / 现价", price.format(asset.avgCost) + " / " + price.format(asset.price)),
          fact("未实现盈亏", sign(asset.unrealizedPnl) + usd.format(asset.unrealizedPnl), tone(asset.unrealizedPnl)));
      }
      info.append(fact("占净资产", weight(asset.weight)));
      if (previous) {
        const lastValue = asset.symbol === cash ? previous.account.cash
          : previous.positions.find(p => p.symbol === asset.symbol)?.marketValue ?? 0;
        info.append(fact("较上一笔", points(100 * (asset.weight - lastValue / previous.account.nav))));
      } else {
        info.append(el("p", "aa-note", record.sequence === 1
          ? "首笔记录建立基准，尚无可比区间。" : "加载更早账页后可比较配置变化。"));
      }
    }
    picker.addEventListener("change", () => choose(picker.value));
    choose(selected.symbol);
  }

  function contributionView(container, previous, record) {
    const description = el("p", "aa-note");
    container.replaceChildren(el("h3", "", "个股收益贡献"), description);
    if (!previous) {
      description.textContent = record.sequence === 1 ? "至少需要两笔相邻快照才能计算。" : "加载更早账页后可计算本期贡献。";
      return;
    }
    const items = contributions(previous, record);
    description.textContent = "第 " + previous.sequence + " → " + record.sequence + " 笔 · " +
      (items.length ? "期末市值减期初市值，加卖出额，减买入额和手续费。再除以期初净资产，换算为百分点。分红、利息等现金项目未单独列出，不计入个股贡献。"
        : "期间无股票持仓和成交。");
    if (!items.length) return;
    const list = el("div", "aa-list");
    list.setAttribute("role", "region");
    list.setAttribute("aria-label", "按贡献排序，含已清仓股票");
    const rest = el("details", "aa-breakdown");
    rest.append(el("summary", "", "再看 " + (items.length - 6) + " 只股票"));
    let visible = 0;
    for (const item of items) {
      const title = el("strong", "", item.symbol);
      const row = el("div", "aa-stock");
      row.append(title);
      if (item.change === null) row.append(el("span", "", "股数与成交未核平，暂不计算"));
      else row.append(el("span", tone(item.change), sign(item.change) + usd.format(item.change)),
        el("span", "", points(item.delta)));
      (visible++ < 6 ? list : rest).append(row);
    }
    if (items.length > 6) list.append(rest);
    container.append(list);
  }

  function comparisonView(container, records, data, qualifies) {
    const rows = comparison(records, data.research?.history || [], data.recommendationHistory?.appearances, qualifies);
    const comparable = rows.filter(row => !row.reason);
    container.replaceChildren(el("h3", "", "纸面计划与真实买入"));
    if (!rows.length) {
      container.append(el("p", "aa-note", "暂无可核验的纸面买入计划。观察名单不计作买入。"));
      return;
    }
    const count = comparable.length;
    const summary = el("p", "aa-note", "已核验的纸面买入计划 " + rows.length + " 项，" + count + " 项可对照同期买入。");
    if (count) {
      const mean = comparable.reduce((sum, row) => sum + row.premium / count, 0);
      summary.append(el("strong", "", " 各计划等权平均价差 " + sign(mean) + mean.toFixed(2) + "%。"));
    }
    const details = el("details", "aa-breakdown");
    details.append(el("summary", "", "查看历次价量差异与缺口"),
      el("p", "aa-note", "按已加载的第 " + records[0].sequence + " 至 " + records.at(-1).sequence
        + " 笔快照对照。每项取计划公开后至有效期结束的同股买入，按股数加权算成交均价，未含手续费。价差和股数差均用实际值减计划值，价差再除以计划参考价。"),
      el("p", "aa-note", "成交记录没有对应的研究编号，无法认定订单来源。账户规模可能不同，价量差异仅供核对。时间均为北京时间。"));
    const list = el("div", "aa-list");
    list.setAttribute("role", "region");
    list.setAttribute("aria-label", "按研究期次逐项对照");
    const rest = el("details", "aa-breakdown");
    rest.append(el("summary", "", "再看 " + (rows.length - 5) + " 项计划"));
    let visible = 0;
    for (const row of rows) {
      const { plan } = row;
      const entry = el("div", "aa-plan");
      entry.append(el("strong", "", plan.symbol + " · 第 " + row.sequence + " 期"));
      if (Number.isFinite(row.start) && Number.isFinite(row.end)) {
        entry.append(el("p", "", stamp(row.start) + " 至 " + stamp(row.end)));
      }
      entry.append(fact("计划参考", amount.format(plan.shares) + " 股 × " + price.format(plan.entry_price)));
      if (row.reason) entry.append(el("p", "aa-note", row.reason));
      else {
        const gap = row.shares - plan.shares;
        entry.append(fact("同期买入", amount.format(row.shares) + " 股 × " + price.format(row.mean)),
          fact("股数差 / 价差", sign(gap) + amount.format(gap) + " 股 / " + sign(row.premium) + row.premium.toFixed(2) + "%"));
      }
      (visible++ < 5 ? list : rest).append(entry);
    }
    if (rows.length > 5) list.append(rest);
    details.append(list);
    container.append(summary, details);
  }

  function render(root, dashboard, qualifies = () => false) {
    if (!root) return;
    const old = views.get(root);
    old?.request?.abort();
    views.delete(root);
    root.hidden = false;
    root.setAttribute("aria-label", "真实账户资产配置回放");
    const unavailable = () => root.replaceChildren(el("p", "aa-message", "账户明细暂时无法核对，请刷新账簿。"));
    if (dashboard?.status === "awaiting_first_record") {
      root.replaceChildren(el("p", "aa-message", "等待首笔真实账户快照。"));
      return;
    }
    const history = dashboard?.history;
    const latest = dashboard?.latest;
    if (!latest || !Array.isArray(history) || !history.length || !Array.isArray(dashboard.records)) {
      unavailable();
      return;
    }
    const recent = dashboard.records.length ? dashboard.records : [latest];
    if (recent[0]?.hash !== latest.hash || recent[0]?.asOf !== latest.asOf) {
      unavailable();
      return;
    }
    const ids = verifiedPage(recent, history, 0, new Set());
    if (!ids) {
      unavailable();
      return;
    }
    const current = old?.hash === latest.hash && !!latest.hash && old.records.at(-1).asOf === latest.asOf;
    const view = current ? old : { hash: latest.hash, records: [...recent].reverse(), ids, selected: latest.sequence };
    views.set(root, view);
    const header = el("div", "aa-header");
    const title = el("h2", "", history.length > 1 ? "资产配置回放" : "资产配置");
    const status = el("span", "aa-date");
    status.setAttribute("role", "status");
    header.append(title, status);
    const portfolio = el("div", "aa-portfolio");
    const controls = el("div", "aa-controls");
    const slider = el("input", "aa-timeline");
    slider.type = "range";
    slider.setAttribute("aria-label", "按账页回放配置");
    const previous = button("上一笔", () => show(view.selected - 1));
    const next = button("下一笔", () => show(view.selected + 1));
    controls.append(previous, slider, next);
    const more = el("div", "aa-more");
    const counter = el("span");
    const notice = el("span");
    notice.setAttribute("role", "status");
    const earlier = button("加载更早账页", loadEarlier);
    more.append(counter, earlier, notice);
    const analysis = el("div", "aa-analysis");
    const changes = el("div");
    const review = el("div");
    analysis.append(changes, review);
    root.replaceChildren(header, controls, portfolio, more, analysis);
    function show(sequence) {
      const index = sequence - view.records[0].sequence;
      const record = view.records[index];
      if (!record) return;
      view.selected = sequence;
      previous.disabled = index === 0;
      next.disabled = sequence === history.length;
      slider.value = String(sequence);
      status.textContent = "第 " + sequence + " 笔 · " + stamp(record.asOf) + " 北京时间";
      slider.setAttribute("aria-valuetext", status.textContent);
      assetView(portfolio, record, view.records[index - 1], view);
      contributionView(changes, view.records[index - 1], record);
    }
    function refresh() {
      const count = view.records.length;
      slider.min = String(view.records[0].sequence);
      slider.max = String(history.length);
      controls.hidden = count === 1;
      more.hidden = history.length === 1;
      counter.textContent = "已加载 " + count + " / " + history.length + " 笔";
      earlier.hidden = count === history.length;
      show(view.selected);
      comparisonView(review, view.records, dashboard, qualifies);
    }
    async function loadEarlier() {
      if (earlier.disabled || earlier.hidden) return;
      earlier.disabled = true;
      notice.textContent = "读取中…";
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), 12000);
      view.request = controller;
      const offset = view.records.length;
      const limit = Math.min(20, history.length - offset);
      try {
        const response = await fetch("/api/public/records?limit=" + limit + "&offset=" + offset, {
          method: "GET", cache: "no-store", credentials: "omit", signal: controller.signal,
        });
        if (!response.ok) throw new Error("HTTP_" + response.status);
        const page = await response.json();
        if (controller.signal.aborted || views.get(root) !== view) return;
        const additional = page?.schemaVersion === 1 && page.total === history.length
          && page.offset === offset && page.limit === limit && page.records?.length === limit
          && verifiedPage(page.records, history, offset, view.ids);
        if (!additional) {
          notice.textContent = "账页与当前记录不一致，请刷新账簿。";
          return;
        }
        for (const id of additional) view.ids.add(id);
        view.records = [...page.records].reverse().concat(view.records);
        notice.textContent = "已补入 " + limit + " 笔。";
        refresh();
      } catch (error) {
        notice.textContent = error.name === "AbortError" ? "读取超时，请重试。" : "暂时无法读取更早账页，请重试。";
      } finally {
        window.clearTimeout(timer);
        earlier.disabled = false;
        if (view.request === controller) delete view.request;
      }
    }
    slider.addEventListener("input", () => show(Number(slider.value)));
    refresh();
  }

  window.TigerAtlasAccount = Object.freeze({ render });
})();
