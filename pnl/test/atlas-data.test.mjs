import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// Synthetic public projections only. No quote/network/ledger access.
const window = {tigerStockDirectory: {TST: ['测试证券', '测试行业']}};
vm.runInNewContext(readFileSync(new URL('../public/atlas-data.js', import.meta.url), 'utf8'), {window});
const {build} = window.TigerAtlasData;
const qualify = row => row.model?.passed === true;
const dates = ['2026-01-02', '2026-01-05', '2026-01-06', '2026-01-07', '2026-01-08', '2026-01-09'];
const day = dates.at(-1);
const stamp = '2026-01-10T00:00:01Z';
const ids = ['run-' + 'a'.repeat(32), 'run-' + 'b'.repeat(32)];
const cells = values => ({cells: values.map(value => ({textContent: value,
  querySelector: selector => selector === 'b' ? {textContent: value} : null}))});
const table = (...rows) => ({rows: rows.map(cells)});
const normalize = input => JSON.parse(JSON.stringify(input));

function record(index = 1) {
  const runId = ids[index];
  return {schemaVersion: 3, sequence: index + 1, runId, asOf: stamp, dataAsOf: day, universeSize: 1,
    model: {passed: true}, executionMode: 'paper', status: 'completed', modelMode: 'enabled',
    decisions: [{symbol: 'TST', action: 'watch', targetWeight: 0, runId}],
    executionDecisions: [{symbol: 'TST', action: 'watch', target_weight: 0, market_evidence: [
      {symbol: 'TST', close: 125, as_of: day}], entry_price: null, stop_price: null, shares: null,
      why_this: '测试原因', why_now: '测试时点', action_summary: '合成测试', entry_condition: '等待 132.22 美元',
      sources: [], valid_for: '2026-01-12T16:00:00-05:00'}]};
}

function dashboard() {
  const latest = record();
  return {research: {latest, history: [latest, record(0)]},
    recommendationHistory: {asOf: day, sessions: dates, series: {TST: {[day]: 125}},
      cohorts: {[day]: {stocks: {TST: Object.fromEntries(dates.map((date, i) => [date, 100 + i * 5]))}}}}};
}

function report({runId = ids[1], session = day, date = '2026-01-10', key = '130.00',
  name = '测试证券', action = 'watch', close = '125.00', extra = []} = {}) {
  const tables = [
    table(['股票', '行情可用', '基础硬筛', 'A/B/C 形态', '逐股数值资格', '模型动作'],
      ['TST · ' + name + ' · 行业', '通过', '通过', '拒绝（no_entry_setup）', '拒绝（market_block）', action]),
    table(['标的', '日K收盘价', '关键位', '所属赛道'], ['TST', close, key, '测试产业链']),
    table(['阶段', '产业链', '景气', '领涨环节', '轮动', '热区'], ['扩张', '测试产业链', '6.1', '中游', '轮动样本', '🔥']),
    ...extra,
  ];
  const script = 'throw new Error("Report script must never run");\nconst dailyHistory='
    + JSON.stringify({runId}) + ';const dailySession=' + JSON.stringify(session) + ';';
  return {
    querySelectorAll(selector) {
      if (selector === 'body > script') return [{textContent: script}];
      if (selector === 'main > #tab-daily') return [{querySelectorAll: () => tables}];
      throw new Error('Unexpected selector');
    },
    querySelector() { return {textContent: '报告日期（北京） ' + date + ' · 行情收盘日（纽约） ' + session}; },
  };
}

test('no model validation or rejected latest never promotes the preceding edition', () => {
  const d = dashboard();
  assert.equal(build(d, report()).latest, null);
  assert.equal(build(null, null, qualify).periods.length, 0);
  d.research.latest.model.passed = false;
  const data = build(d, report(), qualify);
  assert.equal(data.latest, null);
  assert.deepEqual(normalize(data.periods.map(p => p.sequence)), [1]);
  assert.equal(data.stocks.length, 0);
  assert.equal(data.pool.length, 0);
});

test('ignores unapproved research, duplicate securities, mismatched actions and impossible dates', () => {
  for (const change of [
    row => { row.status = 'completed_degraded'; },
    row => { row.modelMode = 'passthrough'; },
    row => { row.executionMode = 'live'; },
    row => { row.decisions[0].action = 'buy'; },
    row => { row.executionDecisions[0].market_evidence[0].close = NaN; },
    row => { row.dataAsOf = '2026-02-31'; row.executionDecisions[0].market_evidence[0].as_of = row.dataAsOf; },
    row => { row.decisions.push(row.decisions[0]); row.executionDecisions.push(row.executionDecisions[0]); },
  ]) {
    const d = dashboard();
    change(d.research.latest);
    assert.equal(build(d, null, qualify).latest, null);
  }
});

test('same close has one quote and two ordered, separately published selections', () => {
  const d = dashboard();
  d.research.history.push(record());
  const publishedAt = '2026-01-10T03:00:00Z';
  d.recommendationHistory.appearances = {TST: [
    {runId: ids[1], sequence: 2, marketDate: day, asOf: stamp, publishedAt, action: 'watch'},
    {runId: ids[0], sequence: 1, marketDate: day, asOf: stamp, publishedAt, action: 'buy'},
  ]};
  const before = JSON.stringify(d);
  const doc = new Map([[ids[1], report()], [ids[0], report({runId: ids[0], key: '120'})]]);
  const data = build(d, doc, qualify);
  assert.equal(JSON.stringify(d), before);
  assert.deepEqual(normalize(data.periods.map(p => [p.sequence, p.stocks[0].key])), [[2, 130], [1, 120]]);
  assert.equal(data.stocks[0].points.filter(p => p.date === day).length, 1);
  assert.deepEqual(normalize(data.stocks[0].appearances.map(e => e.publishedAt)), [publishedAt, null]);
  assert.equal(data.chains[0].hot, true);
  assert.equal(data.chains[0].score, 6.1);
  assert.equal(data.stocks[0].group, '测试');
  assert.equal(data.pool[0].riskReason, 'market_block');
  assert.equal(data.pool[0].setup, false);
  assert.equal(data.pool[0].block, true);
});

test('report metadata mismatches, even with identical prices, cannot enrich a different run', () => {
  for (const change of [{runId: ids[0]}, {date: '2026-01-11'}, {session: '2026-01-08'}]) {
    const out = build(dashboard(), report(change), qualify);
    assert.equal(out.reportStatus, 'mismatch');
    assert.equal(out.stocks[0].key, null);
    assert.equal(out.chains.length, 0);
    assert.equal(out.periods[1].reportStatus, 'missing');
  }
});

test('damaged, duplicate, inaccessible or contradictory report data leaves verified decisions usable', () => {
  const doc = report();
  const unreadable = {querySelectorAll() { throw Object.assign(new Error('blocked'), {name: 'SecurityError'}); }};
  const bad = {querySelectorAll: sel => sel === 'body > script' ? [{textContent: '\nconst dailyHistory={x};const dailySession="2026-01-09";'}] : doc.querySelectorAll(sel)};
  for (const invalid of [bad, report({key: 'NaN'}), report({close: '9.90'}), report({action: 'buy'}),
    report({extra: [table(['标的', '日K收盘价', '关键位', '所属赛道'])]})]) {
    const out = build(dashboard(), invalid, qualify);
    assert.equal(out.reportStatus, 'invalid');
    assert.equal(out.pool.length, 0);
    assert.equal(out.stocks[0].key, null);
    assert.equal(out.stocks[0].action, 'watch');
  }
  assert.equal(build(dashboard(), unreadable, qualify).reportStatus, 'missing');
});

test('window anchored on each selection keeps missing sessions and separates adjusted and frozen closes', () => {
  const d = dashboard(), h = d.recommendationHistory;
  h.sessions = [...dates, '2026-01-12', '2026-01-13', '2026-01-13', '2026-01-14'];
  h.asOf = '2026-01-13';
  delete h.cohorts[day].stocks.TST[dates[2]];
  h.series.TST = {[day]: 123, '2026-01-10': 200, '2026-01-12': 0, '2026-01-13': 124,
    '2026-01-14': 110, '2026-01-01': -1, '2025-02-31': 111};
  const s = build(d, null, qualify).stocks[0];
  assert.equal(s.close, 125);
  assert.deepEqual(normalize(s.before.map(p => p.close)), [100, 105, null, 115, 120, 123]);
  assert.deepEqual(normalize(s.after.map(p => p.close)), [123, null, 124]);
  assert.equal(s.points.length, 8);
});

test('V2 respects each security date and will not infer a horizon from sparse bars alone', () => {
  const d = dashboard(), record = d.research.latest;
  record.schemaVersion = 2;
  record.dataAsOf = '2026-01-09T21:00:00Z';
  record.executionDecisions[0].market_evidence[0].as_of = '2026-01-08';
  d.recommendationHistory.sessions = [];
  const s = build(d, null, qualify).stocks[0];
  assert.equal(s.marketDate, '2026-01-08');
  assert.equal(s.before.length, 1);
  assert.equal(s.after.length, 1);
  assert.equal(s.points.length, 6);
  assert.equal(s.key, null);
  assert.equal(s.group, '未标注');
  assert.equal(s.name, '测试证券');
});

test('optional structured projection supports non-HTML publishers, preserving unknowns and zero scores', () => {
  const d = dashboard();
  d.research.latest.schemaVersion = 2;
  d.research.latest.universeSize = 2;
  d.research.latest.atlas = {
    pool: [{code: 'TST', action: 'watch', quote: true, setup: null, ok: true,
      reason: '', setupReason: '', riskReason: '', watch: true, block: false},
      {code: 'NA', action: null, quote: false, setup: null, ok: null,
        reason: '', setupReason: '', riskReason: '', watch: false, block: false}],
    stocks: [{code: 'TST', key: 119, group: '测试产业链'}],
    chains: [{name: '测试产业链', score: 0, hot: false, phase: '衰退', rotation: '', leader: '上游'}],
  };
  const result = build(d, null, qualify);
  assert.equal(result.reportStatus, 'verified');
  assert.equal(result.chains[0].score, 0);
  assert.equal(result.pool[0].setup, null);
  assert.equal(result.pool[0].ok, true);
  assert.equal(result.pool[1].ok, null);
  assert.equal(result.pool[0].group, '测试');
  assert.equal(result.stocks[0].key, 119);
  assert.equal(result.periods[1].stocks[0].key, null);
  d.research.latest.atlas.pool[0].block = true;
  assert.equal(build(d, null, qualify).reportStatus, 'invalid');
});

test('allowlisted values only, no arbitrary ledger, report, account or DOM content leaks', () => {
  const d = dashboard();
  d.latest = {account: {privateAnnotation: 'PRIVATE-FIXTURE'}};
  d.research.latest.model.extra = 'PRIVATE-FIXTURE';
  d.research.latest.executionDecisions[0].why_now = '<img src="PRIVATE-FIXTURE">';
  d.research.latest.executionDecisions[0].sources = [{url: 'https://example.invalid/PRIVATE-FIXTURE'}];
  const result = build(d, report({name: '<a>PRIVATE-FIXTURE</a>'}), qualify);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE-FIXTURE/);
  assert.equal(result.stocks[0].sourceCount, 1);
});
