import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { dashboard, selectionHistory } from '../lib/projection.mjs';

const source = await readFile(new URL('../public/atlas-account.js', import.meta.url), 'utf8');

class Element {
  constructor(tag) {
    this.tag = tag;
    this.children = [];
    this.handlers = {};
    this.attrs = {};
    this.className = '';
    this.label = '';
  }
  get textContent() { return this.label + this.children.map(child => child.textContent).join(''); }
  set textContent(text) { this.label = String(text); this.children = []; }
  set innerHTML(value) { assert.fail('Unexpected HTML ' + value); }
  append(...items) { this.children.push(...items); }
  replaceChildren(...items) { this.children = items; this.label = ''; }
  addEventListener(key, action) { this.handlers[key] = action; }
  setAttribute(key, value) {
    this.attrs[key] = String(value);
    if (key === 'class') this.className = value;
  }
  all(css) {
    return [this, ...this.children.flatMap(item => item.all(css))].filter(node => node.className.split(' ').includes(css));
  }
  one(css) { const results = this.all(css); assert.equal(results.length, 1, css); return results[0]; }
}

function page(fetch = () => assert.fail('Unexpected request')) {
  const root = new Element('section');
  const window = { setTimeout, clearTimeout };
  const document = { createElement: tag => new Element(tag), createElementNS: (_, tag) => new Element(tag) };
  runInNewContext(source, { window, document, fetch, AbortController });
  const render = (data, qualifies = () => true) => window.TigerAtlasAccount.render(root, data, qualifies);
  return { root, render };
}

const at = hours => new Date(Date.UTC(2025, 5, 1, hours)).toISOString();
const position = (symbol, quantity, price, avgCost) => ({ symbol, quantity, avgCost, price, marketValue: quantity * price });
const trade = (hour, symbol, quantity, price, side = 'buy') => ({
  id: symbol + hour, executedAt: at(hour), symbol, side, quantity, price, fees: 1,
});
function snapshot(sequence, cash = 1000, positions = [], trades = [], netExternalFlow = 0) {
  const nav = cash + positions.reduce((sum, p) => sum + p.marketValue, 0);
  return { sequence, hash: sequence.toString(16).padStart(64, '0'), record: {
    asOf: at(10 * sequence), account: { currency: 'USD', cash, nav }, positions, trades, decisions: [], netExternalFlow,
  } };
}
const series = [
  snapshot(1),
  snapshot(2, 1090, [position('BRK.B', 4, 28, 27)], [trade(13, 'BRK.B', 1, 24), trade(15, 'BRK.B', 3, 28)], 200),
  snapshot(3, 1193, [], [trade(21, 'BRK.B', 4, 26, 'sell')]),
];

function plan(sequence, symbol = 'BRK.B', publish = 12, expiry = 16) {
  const record = { schemaVersion: 2, runId: 'paper-' + sequence, executionMode: 'paper', modelMode: 'enabled',
    status: 'completed', asOf: at(publish - 1), executionDecisions: [{
      symbol, action: 'buy', market_evidence: [{ as_of: '2025-05-30' }], entry_price: 25, shares: 5, valid_for: at(expiry),
    }] };
  return { sequence, acceptedAt: at(publish), record };
}
function dataWithPlans(...entries) {
  return { ...dashboard(series), recommendationHistory: selectionHistory({}, entries),
    research: { history: entries.map(({ record, sequence }) => ({ ...record, sequence })) } };
}

test('unavailable, awaiting and cash-only snapshots never synthesize a return, order or holding', () => {
  const { render, root } = page();
  render(null);
  assert.match(root.textContent, /暂时无法核对/);
  render(dashboard([]));
  assert.match(root.textContent, /等待首笔/);
  const data = dashboard([snapshot(1)]);
  data.research = { history: [{ status: 'completed', executionMode: 'paper', executionDecisions: [
    { symbol: 'WATCH', action: 'watch', target_weight: 0 },
  ] }] };
  render(data);
  assert.equal(root.one('aa-controls').hidden, true);
  assert.match(root.textContent, /2025.06.01 18:00:00 北京/);
  assert.match(root.textContent, /100\.00%/);
  assert.match(root.textContent, /仅有现金/);
  assert.match(root.textContent, /首笔记录建立基准/);
  assert.doesNotMatch(root.textContent, /WATCH|平均价差|百分点/);
});

test('replay preserves dates within a day and attributes only reconciled share changes, including complete exits', () => {
  const { render, root } = page();
  const data = dashboard(series);
  const original = structuredClone(data);
  render(data);
  assert.match(root.one('aa-stock').textContent, /BRK\.B-\$9\.00-0\.7488 个百分点/);
  const [previous, slider, next] = root.one('aa-controls').children;
  assert.equal(next.disabled, true);
  previous.handlers.click();
  assert.equal(slider.value, '2');
  assert.match(root.one('aa-stock').textContent, /BRK\.B\+\$2\.00\+0\.2 个百分点/);
  root.all('aa-orb')[1].handlers.click();
  assert.match(root.one('aa-info').textContent, /4 股.*\$27\.00 \/ \$28\.00.*\+\$4\.00/);
  const orbs = root.all('aa-orb');
  const [a, b] = orbs.map(orb => Number(orb.children[1].attrs.r));
  assert.ok(Math.abs((a / b) ** 2 - 1090 / 112) < .00001);
  render(data);
  assert.equal(root.one('aa-timeline').value, '2');
  const timeline = root.one('aa-timeline');
  timeline.value = '1';
  timeline.handlers.input();
  assert.equal(root.one('aa-controls').children[0].disabled, true);
  assert.equal(root.all('aa-stock').length, 0);
  assert.deepEqual(data, original);
  render(dashboard([snapshot(1), snapshot(2, 995, [position('ABC', 1, 5, 5)])]));
  assert.match(root.textContent, /股数与成交未核平/);
});

test('quantity-weighted real purchases compared only with verified paper buys after publication', () => {
  const { render, root } = page();
  const data = dataWithPlans(plan(1), plan(2, 'ZZZ'), plan(3, 'AAA', 32, 35), plan(4, 'NOTOK'), plan(5, 'NOPUB'));
  delete data.recommendationHistory.appearances.NOPUB;
  render(data, record => record.sequence !== 4);
  assert.match(root.textContent, /4 项，1 项可对照同期买入/);
  assert.match(root.textContent, /等权平均价差 \+8\.00%/);
  assert.match(root.textContent, /4 股 × \$27\.00.*-1 股 \/ \+8\.00%/);
  assert.match(root.textContent, /同期未见该股买入回报/);
  assert.match(root.textContent, /未覆盖完整时段/);
  assert.match(root.textContent, /发布时间或有效期无法核对/);
  assert.doesNotMatch(root.textContent, /NOTOK/);
  render(dataWithPlans(plan(1, 'BRK.B', 13, 15)));
  assert.match(root.textContent, /3 股 × \$28\.00.*-2 股 \/ \+12\.00%/);
  render(dataWithPlans(plan(1), plan(2, 'BRK.B', 14, 18)));
  assert.equal(root.all('aa-plan').filter(item => item.textContent.includes('时段重叠')).length, 2);
  assert.doesNotMatch(root.textContent, /等权平均价差/);
});

test('capacity and malformed rows: pick any asset and reject stale or inconsistent data', () => {
  const { render, root } = page();
  const rows = Array.from({ length: 500 }, (_, i) => position('X' + i, 1, 1000 - i, 900));
  render(dashboard([snapshot(1, 0, rows)]));
  assert.equal(root.all('aa-orb').length, 12);
  const picker = root.one('aa-picker');
  assert.equal(picker.children.length, 500);
  picker.value = 'X499';
  picker.handlers.change();
  assert.match(root.one('aa-map').textContent, /X499/);
  assert.match(root.one('aa-info').textContent, /X499.*-\$399\.00/);
  for (const mutate of [
    data => { data.records[1].sequence = 3; },
    data => { data.records[1].positions[0].symbol = '<script>'; },
    data => { data.records[1].positions[0].price = NaN; },
    data => { data.records[1].trades[0].fees = -1; },
    data => { data.records[1].account.cash = 0; },
    data => { data.records[1].trades[1].id = data.records[1].trades[0].id; },
    data => { data.records[1].trades[1].executedAt = at(10); },
  ]) {
    const bad = dashboard(series);
    mutate(bad);
    render(bad);
    assert.match(root.textContent, /无法核对/);
    assert.equal(root.all('aa-map').length, 0);
  }
});

test('load earlier pages only on request, prevent concurrent loads and reject moved cursors or denied reads', async () => {
  const ledger = Array.from({ length: 21 }, (_, i) => snapshot(i + 1));
  const data = dashboard(ledger);
  const first = dashboard([ledger[0]]).latest;
  const calls = [];
  const { render, root } = page(async (url, { method, credentials }) => {
    calls.push({ url, method, credentials });
    return { ok: calls.length > 1, status: 403, json: async () => ({
      schemaVersion: 1, limit: 1, offset: 20, total: calls.length === 2 ? 22 : 21, records: [first],
    }) };
  });
  render(data);
  const earlier = root.one('aa-more').children[1];
  assert.equal(calls.length, 0);
  await Promise.all([earlier.handlers.click(), earlier.handlers.click()]);
  assert.equal(calls.length, 1);
  assert.equal(earlier.disabled, false);
  assert.match(root.textContent, /请重试/);
  assert.deepEqual(calls[0], { url: '/api/public/records?limit=1&offset=20', method: 'GET', credentials: 'omit' });
  await earlier.handlers.click();
  assert.match(root.textContent, /不一致/);
  assert.equal(root.one('aa-timeline').min, '2');
  await earlier.handlers.click();
  assert.equal(root.one('aa-timeline').min, '1');
  assert.equal(earlier.hidden, true);
  render(data);
  assert.equal(root.one('aa-timeline').min, '1');
});

test('a dashboard refresh cancels a slower earlier-page request without merging its stale result', async () => {
  const ledger = Array.from({ length: 21 }, (_, i) => snapshot(i + 1));
  let release;
  let signal;
  const { render, root } = page((_url, options) => {
    signal = options.signal;
    return new Promise(resolve => { release = resolve; });
  });
  render(dashboard(ledger));
  const pending = root.one('aa-more').children[1].handlers.click();
  render(dashboard(ledger));
  assert.equal(signal.aborted, true);
  release({ ok: true, json: async () => ({
    schemaVersion: 1, limit: 1, offset: 20, total: 21, records: [dashboard([ledger[0]]).latest],
  }) });
  await pending;
  assert.equal(root.one('aa-timeline').min, '2');
  assert.equal(root.one('aa-more').children[1].disabled, undefined);
});

test('two thousand intraperiod executions, sold-out names and large plan lists remain reviewable', () => {
  const { render, root } = page();
  const fills = Array.from({ length: 1000 }, (_, n) => [
    trade(13, 'Y' + n, 1, 12), trade(14, 'Y' + n, 1, 15, 'sell'),
  ]).flat();
  const data = dataWithPlans(...Array.from({ length: 7 }, (_, i) => plan(i + 1, 'Y' + i)));
  render({ ...data, ...dashboard([snapshot(1, 20000), snapshot(2, 21000, [], fills)]), research: data.research });
  assert.equal(root.all('aa-stock').length, 1000);
  assert.match(root.textContent, /再看 994 只股票/);
  assert.match(root.textContent, /再看 2 项计划/);
  assert.match(root.textContent, /7 项可对照同期买入/);
  assert.match(root.textContent, /等权平均价差 -52\.00%/);
  assert.match(root.all('aa-stock')[0].textContent, /Y0\+\$1\.00\+0\.005 个百分点/);
});

test('earlier page timeout releases controls and preserves displayed snapshot', async () => {
  const ledger = Array.from({ length: 21 }, (_, i) => snapshot(i + 1));
  const { render, root } = page(async () => { throw new DOMException('test timeout', 'AbortError'); });
  render(dashboard(ledger));
  const earlier = root.one('aa-more').children[1];
  await earlier.handlers.click();
  assert.equal(earlier.disabled, false);
  assert.match(root.textContent, /读取超时/);
  assert.equal(root.one('aa-timeline').value, '21');
});
