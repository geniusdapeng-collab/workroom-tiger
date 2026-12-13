"use strict";

(() => {
  const positive = value => Number.isFinite(value) && value > 0;
  const move = (from, to) => {
    const delta = positive(from) && positive(to) ? 100 * (to / from - 1) : null;
    return Number.isFinite(delta) ? delta : null;
  };
  function change(stock, days, forward = false) {
    const points = forward ? stock.after : stock.before;
    if (!Number.isInteger(days) || days <= 0 || points.length <= days) return null;
    const anchor = forward ? points[0] : points.at(-1);
    if (anchor.date !== stock.marketDate) return null;
    return forward ? move(anchor.close, points[days].close) : move(points.at(-1 - days).close, anchor.close);
  }

  // Every member must have a close on each shared date. Use fixed equal initial
  // amounts, never average dollar prices, forward-fill, or vary the denominator.
  function compare(groups) {
    const members = groups.flatMap(row => row.members);
    if (!groups.length || groups.some(group => !group.members.length)) return null;
    const maps = members.map(points => new Map(points.map(p => [p.date, p.close])));
    const dates = [...maps[0].keys()].filter(day => maps.every(map => positive(map.get(day)))).sort();
    if (dates.length < 2) return null;
    let offset = 0;
    const lines = groups.map(({label, members}) => {
      const subset = maps.slice(offset, offset += members.length);
      return {label, points: dates.map(date => ({
        date, close: subset.reduce((sum, values) => sum + 100 * values.get(date) / values.get(dates[0]), 0) / subset.length,
      }))};
    });
    return {dates, lines};
  }

  // Find non-overlapping candidates tangent to existing circles. A bounded grid
  // fallback guarantees readable targets on narrow phones and very long lists.
  function pack(weights, width, height, peakWeight = 0, cap = Infinity) {
    if (!weights.length) return {height, circles: []};
    const gap = 10, side = 8, size = Math.min(width, height);
    const peak = Math.max(...weights, peakWeight, 0.01);
    const order = weights.map((weight, i) => ({i, ratio: 0.53 + 0.47 * Math.sqrt(weight / peak)}))
      .sort((a, b) => b.ratio - a.ratio);
    if (weights.length <= 24) {
      const bound = Math.min(cap, size / 2 - side, Math.sqrt(width * height * 0.71 /
        (Math.PI * order.reduce((s, row) => s + row.ratio ** 2, 0))));
      for (let scale = bound; scale >= 26; scale *= 0.963) {
        const circles = [];
        for (const {i, ratio} of order) {
          const r = Math.max(27, scale * ratio);
          let candidate = null, best = Infinity;
          function consider(x, y) {
            if (x < r + side || y < r + side || x > width - r - side || y > height - r - side) return;
            const score = ((x - width / 2) / width) ** 2 + ((y - height / 2) / height) ** 2;
            if (score >= best || circles.some(c => (c.x - x) ** 2 + (c.y - y) ** 2 < (r + c.r + gap - .01) ** 2)) return;
            best = score;
            candidate = {i, x, y, r};
          }
          if (!circles.length) consider(width / 2, height / 2);
          for (const other of circles) {
            for (let j = 0; j < 96; j++) {
              const angle = j * Math.PI / 48;
              consider(other.x + (other.r + r + gap) * Math.cos(angle),
                other.y + (other.r + r + gap) * Math.sin(angle));
            }
          }
          for (const x of [r + side, width - r - side]) for (const y of [r + side, height - r - side]) consider(x, y);
          if (!candidate) break;
          circles.push(candidate);
        }
        if (circles.length === weights.length) return {height, circles: circles.sort((a,b) => a.i - b.i)};
      }
    }
    const cols = Math.max(1, Math.min(weights.length, Math.floor(width / 86)));
    const cell = width / cols;
    const step = Math.min(cell, 126);
    const rows = Math.ceil(weights.length / cols);
    const h = Math.max(height, rows * step + 2 * side);
    const circles = order.map(({i, ratio}, index) => ({
      i, x: (index % cols + 0.5) * cell,
      y: (h - rows * step) / 2 + (Math.floor(index / cols) + .5) * step,
      r: Math.min((step - 16) / 2, Math.max(27, (step - 16) / 2 * ratio)),
    }));
    return {height: h, circles: circles.sort((a,b) => a.i - b.i)};
  }
  window.TigerAtlasMath = Object.freeze({move, change, compare, pack});
})();
