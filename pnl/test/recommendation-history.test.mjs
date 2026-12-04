import test from 'node:test';
import assert from 'node:assert/strict';
import { refreshHistory } from '../lib/recommendation-history.mjs';

const dates = ['2026-11-25','2026-11-27','2026-11-30','2026-12-01','2026-12-02','2026-12-03','2026-12-04'];
const catalog = dates.reduce((bars, day, i) => Object.assign(bars, { [day]:100 + i }), {});
const record = (dataAsOf, symbols) => ({schemaVersion:3, status:'completed', runId:dataAsOf,
  dataAsOf, executionDecisions:symbols.map(symbol=>({symbol}))});

test('old selections gain actual closes when later records select a different symbol', async () => {
  const original = record(dates[0], ['PG']);
  let history = {cohorts:{}};
  await refreshHistory(history, [original], async () => catalog, new Date('2026-11-25T22:00:00Z'));
  assert.deepEqual(history.cohorts[dates[0]].stocks.PG, {[dates[0]]:100});
  history = JSON.parse(JSON.stringify(history));
  const next = record(dates[1], ['HD']);
  const fetched = [];
  const get = async s => { fetched.push(s); return catalog; };
  await refreshHistory(history, [original,next], get, new Date('2026-12-04T22:00:00Z'));
  const older = history.cohorts[dates[0]];
  assert.deepEqual(Object.keys(older.stocks.PG), dates.slice(0,6));
  assert.deepEqual(older.forward, dates.slice(0,6));
  assert.ok(fetched.includes('PG'));
  assert.equal(older.stocks.PG[dates[5]], 105);
  const saved = structuredClone(history);
  await refreshHistory(history, [original,next], get, new Date('2026-12-04T22:00:00Z'));
  assert.deepEqual(history,saved);
});
