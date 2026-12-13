import test from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { createPnlServer } from '../server.mjs';
import { selectionHistory } from '../lib/projection.mjs';
import { refreshHistory, recordSelections } from '../lib/recommendation-history.mjs';
import { instructionFixture, modelResearchFixture } from './model-fixture.mjs';

const friday = '2026-01-02';
const monday = '2026-01-05';
const first = modelResearchFixture({
  runId: 'report-0001', asOf: '2026-01-03T00:01:00Z',
  executionDecisions: [instructionFixture({symbol:'PG'}), instructionFixture({symbol:'IBM'})],
});
const second = modelResearchFixture({
  runId: 'report-0002', idempotencyKey:'second-round', asOf:'2026-01-04T00:01:00Z',
  executionDecisions: [instructionFixture({symbol:'PG',action:'buy'}), instructionFixture({symbol:'GE'})],
});

test('same close, two independent research editions, no extra quote or dropped symbol', async () => {
  const history = {cohorts: { [friday]: { runId:first.runId, stocks:{PG:{[friday]: 99}, IBM:{}} } }};
  const quote = async () => ({[friday]:101, [monday]:104});
  await refreshHistory(history,[first,second],quote,new Date('2026-01-04T21:30:00Z'));
  assert.deepEqual(history.sessions,[friday]);
  const group = history.cohorts[friday];
  assert.deepEqual(group.selections, {'report-0001':['PG','IBM'], 'report-0002':['PG','GE']});
  assert.deepEqual(Object.keys(group.stocks), ['PG','IBM','GE']);
  assert.deepEqual(group.stocks.GE, {[friday]:101});
  const saved = structuredClone(history);
  recordSelections(history,[first,second]);
  assert.deepEqual(history,saved);
  await refreshHistory(history,[first,second],quote,new Date('2026-01-05T21:30:00Z'));
  assert.deepEqual(history.sessions,[friday,monday]);
  assert.deepEqual(history.series.PG, {[friday]:101,[monday]:104});
  await assert.rejects(refreshHistory(history,[first,second],async () => ({[friday]:105}),
    new Date('2026-01-06T20:00:00Z')), /Benchmark data regressed/);
  assert.equal(history.asOf,monday);
});

test('a legacy stock uses its own evidenced date, a missing bar remains missing', async () => {
  const history = {cohorts:{}};
  const legacy = {...first,dataAsOf:'2026-01-03T00:00:00Z', runId:'__proto__'};
  await refreshHistory(history,[legacy],async sym => sym === 'SPY'
    ? {[friday]:200,[monday]:203} : {[friday]:99},new Date('2026-01-05T23:00:00Z'));
  assert.deepEqual(history.sessions,[friday,monday]);
  assert.deepEqual(history.series.PG, {[friday]:99});
  assert.equal(Object.hasOwn(history.cohorts[friday].selections, '__proto__'), true);
  assert.equal(Object.getPrototypeOf(history.cohorts[friday].selections), Object.prototype);
  const entries = [legacy,{...second,status:'completed_degraded'}, {...first,schemaVersion:1}]
    .map((record,i) => ({record,sequence:i+1,acceptedAt:record.asOf}));
  const data = selectionHistory(history, entries);
  assert.equal(data.appearances.PG.length,1);
  assert.equal(data.appearances.PG[0].marketDate,friday);
  assert.equal(Object.hasOwn(history,'appearances'),false);
});

test('the public chart reflects each accepted run once even without a quote refresh or account', async t => {
  const dataDir = await mkdtemp(join(tmpdir(),'synthetic-timeline-'));
  const app = await createPnlServer({dataDir,token:'t'.repeat(48)});
  t.after(async () => { await app.close(); await rm(dataDir,{recursive:true,force:true}); });
  await new Promise((resolve,reject) => app.server.once('error',reject).listen(0,'127.0.0.1',resolve));
  const [r1,replay] = await Promise.all([first,first].map(x => app.researchLedger.append(x)));
  assert.ok(replay.replayed);
  const r2 = await app.researchLedger.append(second);
  const res = await fetch('http://127.0.0.1:' + app.server.address().port + '/api/public/dashboard');
  assert.equal(res.status,200);
  const data = await res.json();
  assert.equal(data.latest,null);
  const { appearances, cohorts } = data.recommendationHistory;
  assert.deepEqual(cohorts,{});
  assert.deepEqual(appearances.PG, [r1,r2].map((r,i) => ({sequence:i+1,runId:[first,second][i].runId,
    asOf:r.asOf,publishedAt:r.acceptedAt,marketDate:friday,action:i ? 'buy':'watch'})));
  assert.equal(appearances.GE.length,1);
  assert.equal(appearances.IBM.length,1);
  assert.doesNotMatch(JSON.stringify(appearances), /receiptHash|response_ids|idempotency|second-round|sourceRef|provenance/);
});
