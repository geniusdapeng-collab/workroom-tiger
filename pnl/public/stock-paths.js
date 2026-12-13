(() => {
  const ns = 'http://www.w3.org/2000/svg';
  const positive = n => Number.isFinite(n) && n > 0;
  const price = n => positive(n) ? '$' + n.toFixed(2) : '行情待补';
  const list = rows => Array.isArray(rows) ? rows : [];
  const shortDay = day => day.slice(5).replace('-', '/');
  const weekday = day => '周' + '日一二三四五六'[new Date(day + 'T00:00:00Z').getUTCDay()];
  const label = row => row.action === 'buy' ? '纸面买入' : row.action === 'watch' ? '观察' : '入选';
  const beijing = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
    hourCycle: 'h23', hour: '2-digit', minute: '2-digit', second: '2-digit',
  });

  function stamp(iso) {
    if (typeof iso !== 'string' || !Number.isFinite(Date.parse(iso))) return null;
    const p = Object.fromEntries(beijing.formatToParts(new Date(iso)).map(part => [part.type, part.value]));
    const date = [p.year, p.month, p.day].join('-');
    const time = [p.hour, p.minute, p.second].join(':');
    return {date, time, full: date + ' ' + weekday(date) + ' ' + time};
  }

  function session(day) {
    if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
    const d = new Date(day + 'T00:00:00Z');
    return d.getUTCDay() >= 1 && d.getUTCDay() <= 5 && d.toISOString().slice(0, 10) === day;
  }

  function node(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  }

  function plot(tag, attributes, text = '') {
    const el = document.createElementNS(ns, tag);
    for (const [key, value] of Object.entries(attributes)) el.setAttribute(key, String(value));
    el.textContent = text;
    return el;
  }

  // A dated quote is not a recommendation. Use the ordered publication ledger
  // when present. Older exports bind either run IDs or just a selection date.
  function appearances(history, symbol) {
    if (history.appearances) {
      const seen = new Set();
      return list(history.appearances[symbol]).filter(row => {
        if (!row?.runId || !['watch', 'buy'].includes(row.action)
            || !session(row.marketDate) || seen.has(row.runId)) return false;
        seen.add(row.runId);
        return true;
      });
    }
    const rows = [];
    for (const marketDate of Object.keys(history.cohorts || {}).filter(session).sort()) {
      const group = history.cohorts[marketDate];
      if (group?.selections) {
        for (const [runId, symbols] of Object.entries(group.selections)) {
          if (list(symbols).includes(symbol)) rows.push({marketDate, runId});
        }
      } else if (group?.stocks?.[symbol]) {
        rows.push({marketDate, runId: group.runId});
      }
    }
    return rows;
  }

  function stockWindow(history, day, symbol, forward, runId) {
    const rows = appearances(history, symbol);
    const latest = rows.at(-1);
    const current = runId ? rows.find(row => row.runId === runId)
      : rows.filter(row => row.marketDate === day).at(-1);
    const anchor = current?.marketDate || day;
    const byDay = new Map();
    for (const row of rows) {
      if (!byDay.has(row.marketDate)) byDay.set(row.marketDate, []);
      byDay.get(row.marketDate).push(row);
    }
    // Only observed market sessions supply x coordinates. Missing prices
    // retain their slot and break the line. No dates are derived from a report clock.
    const benchmark = list(history.sessions).filter(session).sort();
    const known = new Set(benchmark);
    const calendar = new Set([...benchmark, history.asOf, ...byDay.keys()]);
    const closes = {};
    for (const date of Object.keys(history.cohorts || {}).sort()) {
      const group = history.cohorts[date];
      for (const d of [...list(group?.backward), ...list(group?.forward)]) calendar.add(d);
      Object.assign(closes, group?.stocks?.[symbol]);
    }
    Object.assign(closes, history.series?.[symbol]);
    for (const date of Object.keys(closes)) calendar.add(date);
    const sessions = [...calendar].filter(d => session(d) && (!known.size || known.has(d)
      || d < benchmark[0] || d > benchmark.at(-1))).sort();
    const since = sessions.filter(d => d >= anchor);
    const days = forward ? since.slice(0, 6) : sessions.slice(-6);
    return {rows, byDay, current, latest, anchor, closes, days, since, forward, symbol};
  }

  function status(view, row) {
    if (row === view.current && row === view.latest) return '本轮 · 最新';
    if (row === view.current) return '本轮';
    return row === view.latest ? '最新' : '历史';
  }

  function actionTag(row) {
    return node('span', row.action === 'buy' ? 'tsp-action tsp-buy' : 'tsp-action', label(row));
  }

  function change(start, end) {
    const percent = (end / start - 1) * 100;
    return (percent > 0 ? '+' : '') + percent.toFixed(2) + '%';
  }

  function heading(view) {
    const {symbol, rows, byDay, closes, days, forward, anchor} = view;
    const head = node('div', 'tsp-head');
    const title = node('div', 'tsp-title');
    title.append(node('span', 'tsp-symbol', symbol),
      node('span', '', forward ? '入选日及随后五个交易日' : '最近六个交易日收盘走势'));
    const stats = node('div', 'tsp-totals');
    if (rows.length) {
      const count = rows.every(row => row.runId) ? rows.length + ' 次入选 · ' : '';
      stats.append(node('strong', '', count + byDay.size + ' 个收盘日'));
      const actions = ['watch', 'buy'].map(action => rows.filter(row => row.action === action))
        .filter(items => items.length).map(items => label(items[0]) + ' ' + items.length + ' 次');
      if (actions.length) stats.append(node('span', '', actions.join(' · ')));
    }
    const last = days.filter(d => positive(closes[d])).at(-1);
    if (forward && last && last > anchor && positive(closes[anchor])) {
      title.append(node('span', 'tsp-return', shortDay(anchor) + ' 至 ' + shortDay(last)
        + ' 收盘涨跌 ' + change(closes[anchor], closes[last])));
    }
    if (forward && days.length < 6) {
      const after = days.filter(d => d > anchor).length;
      title.append(node('span', 'tsp-return', after ? '后续已收盘 ' + after + ' / 5 日' : '等待后续交易日收盘'));
    }
    head.append(title, stats);
    return head;
  }

  function sessionPanel(view, day) {
    const {byDay, closes} = view;
    const hits = byDay.get(day) || [];
    const panel = node('div', 'tsp-session');
    panel.append(node('span', 'tsp-session-date', day + ' ' + weekday(day) + ' · 纽约收盘'),
      node('strong', 'tsp-price', price(closes[day])));
    if (!hits.length) {
      panel.append(node('span', 'tsp-cue', '该收盘日没有入选记录'));
      return panel;
    }
    const shared = hits.length > 1;
    const weekend = hits.some(row => {
      const generated = stamp(row.asOf)?.date;
      return generated && generated > day && ['周六', '周日'].includes(weekday(generated));
    });
    if (shared || weekend) {
      const text = shared ? hits.length + ' 轮共用 ' + shortDay(day) + ' 收盘日' : '引用 ' + shortDay(day) + ' 收盘日';
      panel.append(node('span', 'tsp-shared', (weekend ? '周末报告 · ' : '') + text));
    }
    if (hits.some(row => stamp(row.asOf))) panel.append(node('span', 'tsp-cue', '报告生成 · 北京时间'));
    const featured = hits.slice().reverse().slice(0, 3);
    if (hits.includes(view.current) && !featured.includes(view.current)) featured[2] = view.current;
    for (const row of featured) {
      const item = node('div', 'tsp-hit');
      const clock = stamp(row.asOf);
      item.append(node('span', 'tsp-which', status(view, row)),
        node('span', '', clock ? shortDay(clock.date) + ' ' + weekday(clock.date) + ' ' + clock.time.slice(0, 5)
          : '生成时间未记录'), actionTag(row));
      panel.append(item);
    }
    if (hits.length > 3) panel.append(node('span', 'tsp-cue', '另有 ' + (hits.length - 3) + ' 轮，见逐轮记录'));
    return panel;
  }

  function draw(view) {
    const {days, closes, byDay, current, latest, anchor} = view;
    const frame = node('div', 'tsp-frame');
    const valid = days.map(day => closes[day]).filter(positive);
    if (!days.length) {
      frame.append(node('p', 'tsp-empty', '正在等待可核验的收盘行情。'));
      return frame;
    }
    const high = Math.max(...valid), low = Math.min(...valid);
    const board = node('div', 'tsp-board');
    const svg = plot('svg', {class: 'tsp-plot', width: '100%', height: 146,
      role: 'img', 'aria-label': view.symbol + ' 逐交易日收盘走势，点选日期查看研究'});
    const fill = plot('svg', {width: '100%', height: 146, viewBox: '0 0 1200 146', preserveAspectRatio: 'none'});
    svg.append(fill);
    for (const y of [37, 83, 129]) {
      svg.append(plot('line', {x1: '0', y1: y, x2: '100%', y2: y, class: 'tsp-rule'}));
    }
    let prev;
    const buttons = node('div', 'tsp-buttons');
    buttons.setAttribute('role', 'group');
    buttons.setAttribute('aria-label', '查看各交易日的收盘价与入选记录');
    const readout = node('div', 'tsp-readout');
    readout.setAttribute('aria-live', 'polite');
    const controls = [];
    function select(day) {
      controls.forEach((button, i) => button.setAttribute('aria-pressed', String(days[i] === day)));
      readout.replaceChildren(sessionPanel(view, day));
    }
    const points = [];
    for (const [index, day] of days.entries()) {
      const value = closes[day];
      const hits = byDay.get(day) || [];
      const recent = hits.includes(latest);
      const active = hits.includes(current);
      const x = (index + 0.5) / days.length;
      const cx = (x * 100) + '%';
      const kind = active ? 'current' : recent ? 'latest' : hits.length ? 'prior' : 'plain';
      const name = recent ? '最新' : active ? '本轮' : hits.length ? '历史' : '';
      const badge = hits.length > 1 ? name + '×' + hits.length : name;
      const mixed = new Set(hits.map(row => row.action)).size > 1;
      const action = mixed ? '意见不同' : hits[0]?.action ? label(hits[0]) : '';
      const button = node('button', 'tsp-day tsp-' + kind);
      button.type = 'button';
      button.setAttribute('data-market-date', day);
      button.setAttribute('aria-label', [day, '纽约收盘', price(value), badge, ...hits.map(label)].join(' '));
      const marker = node('span', 'tsp-badge', name);
      if (hits.length > 1) marker.append(node('span', '', '×' + hits.length));
      button.append(node('span', 'tsp-axis-date', shortDay(day)), marker);
      if (action) button.append(node('span', 'tsp-opinion', action));
      button.addEventListener('click', () => select(day));
      controls.push(button);
      buttons.append(button);
      if (!positive(value)) {
        points.push(plot('text', {x: cx, y: 85, class: 'tsp-missing', 'text-anchor': 'middle'}, '待补'));
        prev = null;
        continue;
      }
      const y = high === low ? 83 : 129 - 92 * (value - low) / (high - low);
      if (prev) {
        fill.append(plot('path', {class: 'tsp-area',
          d: 'M' + prev.x * 1200 + ' 146V' + prev.y + 'L' + x * 1200 + ' ' + y + 'V146Z'}));
        svg.append(plot('line', {x1: prev.cx, y1: prev.y, x2: cx, y2: y, class: 'tsp-line'}));
      }
      if (active || recent) points.push(plot('circle', {cx, cy: y, r: 11, class: 'tsp-halo'}));
      points.push(plot('circle', {cx, cy: y, r: hits.length ? 5.5 : 3.5, class: 'tsp-dot tsp-' + kind}));
      const text = value.toFixed(2);
      points.push(plot('text', {x: cx, y: y - 15,
        class: 'tsp-quote' + (text.length > 6 ? ' tsp-wide' : ''), 'text-anchor': 'middle'}, text));
      prev = {x, cx, y};
    }
    svg.append(...points);
    board.append(svg, buttons);
    const focus = days.includes(anchor) ? anchor : days.at(-1);
    select(focus);
    frame.append(board, readout);
    return frame;
  }

  function records(view) {
    const {rows, days, closes, latest} = view;
    const outside = rows.filter(row => !days.includes(row.marketDate));
    const log = node('details', 'tsp-log');
    log.append(node('summary', '', '逐轮入选记录' + (outside.length ? ' · 图外 ' + outside.length + ' 次' : '')));
    for (const row of rows.slice().reverse()) {
      const item = node('div', 'tsp-event');
      const meta = node('div', 'tsp-event-meta');
      const tag = row === latest ? '（最新入选）' : '（曾入选）';
      meta.append(node('strong', '', (row === view.current ? '本轮 ' : '') + (row.sequence ? '#' + row.sequence : '') + tag),
        actionTag(row));
      if (!days.includes(row.marketDate)) meta.append(node('span', 'tsp-offscreen', '图外'));
      const times = node('div', 'tsp-times');
      times.append(node('span', '', '生成 ' + (stamp(row.asOf)?.full || '未记录')),
        node('span', '', '发布 ' + (stamp(row.publishedAt)?.full || '未记录')));
      item.append(meta, times, node('span', 'tsp-settle', '纽约收盘 ' + row.marketDate + '　' + price(closes[row.marketDate])));
      log.append(item);
    }
    log.append(node('span', 'tsp-note', '生成与发布均为北京时间，收盘日为纽约交易日。'));
    return log;
  }

  function priceList(view) {
    const {since, days, closes, byDay, latest} = view;
    const details = node('details', 'tsp-prices');
    const dates = [...new Set([...days, ...since])].sort().reverse();
    details.append(node('summary', '', '逐日收盘价 · 纽约交易日'));
    function populate() {
      for (const date of dates) {
        const item = node('div', 'tsp-price-row');
        const mark = byDay.has(date) ? date === latest?.marketDate ? '（最新入选）' : '（曾入选）' : '';
        item.append(node('span', '', date + mark), node('strong', '', price(closes[date])));
        details.append(item);
      }
    }
    if (dates.length > 30) details.addEventListener('toggle', populate, {once: true});
    else populate();
    return details;
  }

  window.tigerStockChart = (history, day, symbol, forward, runId) => {
    const view = stockWindow(history || {}, day, symbol, forward, runId);
    const result = node('div', 'tsp');
    result.append(heading(view), draw(view));
    const last = view.since.filter(d => positive(view.closes[d])).at(-1);
    if (view.current && !view.days.includes(view.anchor)) {
      result.append(node('span', 'tsp-note', '本轮在图外 · ' + view.anchor + ' 纽约收盘 ' + price(view.closes[view.anchor])));
    }
    if (view.latest && view.latest !== view.current && !view.days.includes(view.latest.marketDate)) {
      result.append(node('span', 'tsp-note', '最新入选在图外 · ' + view.latest.marketDate + ' 纽约收盘 '
        + price(view.closes[view.latest.marketDate])));
    }
    if (!last && view.days.length) result.append(node('p', 'tsp-empty', '该次入选以来的个股收盘行情待补。'));
    else if (last && (last < history.asOf || (!view.days.includes(last)
        && last !== view.latest?.marketDate && last !== view.current?.marketDate))) {
      result.append(node('span', 'tsp-note', '最新可核验收盘 ' + last + '　' + price(view.closes[last])
        + (last < history.asOf ? ' · ' + history.asOf + ' 行情待补' : '')));
    }
    if (view.days.length) result.append(node('span', 'tsp-note', '点选日期查看研究 · 腾讯证券美元收盘序列，可能与报告原始快照不同。'));
    if (view.rows.length) result.append(records(view));
    if (view.days.length) result.append(priceList(view));
    return result;
  };
})();
