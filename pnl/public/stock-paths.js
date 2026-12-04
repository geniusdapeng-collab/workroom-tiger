(() => {
  const ns = 'http://www.w3.org/2000/svg';
  const node = (tag, text) => Object.assign(document.createElement(tag), { textContent: text });
  function plot(tag, attributes, text = '') {
    const el = document.createElementNS(ns, tag);
    for (const [key, value] of Object.entries(attributes)) el.setAttribute(key, String(value));
    el.textContent = text;
    return el;
  }
  function chart(days, closes, marked) {
    const card = document.createElement('div');
    const valid = days.map(d => closes[d]).filter(Number.isFinite);
    if (!valid.length) return node('p', '正在等待可核验的收盘行情。');
    const svg = plot('svg', {viewBox:'0 0 440 128', width:'100%', role:'img', 'aria-label':'逐交易日收盘走势'});
    const min = Math.min(...valid), max = Math.max(...valid);
    let prev;
    const details = document.createElement('details');
    details.append(node('summary', '查看日期和收盘价'));
    for (const [i, d] of days.entries()) {
      const value = closes[d], x = 30 + i * 75;
      svg.append(plot('text', {x, y:122, fill:'currentColor','text-anchor':'middle','font-size':12}, d.slice(5)));
      const mark = marked.includes(d);
      details.append(node('p', d + '　' + (Number.isFinite(value) ? value.toFixed(2) : '行情待补') + (mark ? '　入选' : '')));
      if (!Number.isFinite(value)) { prev = null; continue; }
      const y = max === min ? 55 : 82 - 48 * (value-min)/(max-min);
      if (prev) svg.append(plot('line', {x1:prev.x,y1:prev.y,x2:x,y2:y,stroke:'#3682ab','stroke-width':2.5}));
      svg.append(plot('circle',{cx:x,cy:y,r:mark?5:3,fill:mark?'#aa6619':'#297793'}));
      svg.append(plot('text',{x,y:y-10,fill:'currentColor','text-anchor':'middle','font-size':12},value.toFixed(2)));
      if (mark) svg.append(plot('text',{x,y:104,fill:'currentColor','text-anchor':'middle','font-size':11},'曾入选'));
      prev = { x, y };
    }
    card.append(svg, details);
    return card;
  }
  window.tigerStockChart = (history, day, symbol, forward) => {
    const group = history?.cohorts?.[day];
    const closes = group?.stocks?.[symbol];
    if (!closes) return node('p', '该次推荐的逐日行情待补。');
    const days = (forward ? group.forward : group.backward) || [];
    const marked = days.filter(d => (forward ? d === day : d < day && Boolean(history.cohorts[d]?.stocks[symbol])));
    const result = document.createElement('div');
    if (forward) {
      const last = days.filter(d => Number.isFinite(closes[d])).at(-1);
      if (last && last !== day && closes[day] > 0) {
        const move = (closes[last] / closes[day] - 1) * 100;
        result.append(node('strong', '从 ' + day + ' 入选到 ' + last + '　' + (move>=0?'+':'') + move.toFixed(2) + '%'));
      }
    }
    result.append(chart(days, closes, marked));
    result.append(node('small', '腾讯证券行情，单位美元。涨跌按同一收盘价序列计算。'));
    return result;
  };
})();
